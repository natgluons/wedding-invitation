const headers = {
  'Content-Type':'application/json; charset=utf-8',
  'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':'Content-Type, Authorization, X-Invitation-Code, X-Camera-Device, X-Image-Width, X-Image-Height, X-Image-Source',
  'X-Content-Type-Options':'nosniff'
};
const reply = (body, status=200) => Response.json(body,{status,headers});
// Album-dashboard uploads are not tied to a guest invitation. The sentinel
// owner keeps them out of every guest's exposure count; schema.sql exempts it
// from the quota trigger.
const ALBUM_ADMIN_OWNER = 'album-admin';
const DEFAULT_PUBLIC_CAMERA_LIMIT = 12;
const DEFAULT_PUBLIC_CAMERA_GLOBAL_LIMIT = 2000;
function publicCameraLimit(env) {
  const n = Number(env.PUBLIC_CAMERA_LIMIT);
  return Number.isInteger(n) && n > 0 && n <= 200 ? n : DEFAULT_PUBLIC_CAMERA_LIMIT;
}
function publicCameraGlobalLimit(env) {
  const n = Number(env.PUBLIC_CAMERA_GLOBAL_LIMIT);
  return Number.isInteger(n) && n > 0 && n <= 50000 ? n : DEFAULT_PUBLIC_CAMERA_GLOBAL_LIMIT;
}
function publicDeviceSecret(env) {
  return String(env.SYNC_SECRET || env.CAMERA_ADMIN_SECRET || ADMIN_PASSWORD);
}
async function signPublicDevice(id, env) {
  const sig = (await sha256(`${publicDeviceSecret(env)}|public-device|${id}`)).slice(0, 24);
  return `${id}.${sig}`;
}
async function verifyPublicDevice(token, env) {
  const raw = String(token || '').trim();
  const match = raw.match(/^([a-f0-9-]{36})\.([a-f0-9]{24})$/);
  if (!match) return null;
  const expected = await signPublicDevice(match[1], env);
  if (await sha256(raw) !== await sha256(expected)) return null;
  const hash = (await sha256(`public-device:${match[1]}`)).slice(0, 32);
  return {id: match[1], token: raw, hash, prefix: `public/${hash}/`};
}
async function mintPublicDevice(env) {
  const id = crypto.randomUUID();
  const token = await signPublicDevice(id, env);
  const hash = (await sha256(`public-device:${id}`)).slice(0, 32);
  return {id, token, hash, prefix: `public/${hash}/`};
}
const WEDDING_START = Date.parse('2027-01-17T19:00:00+07:00');
// Fallbacks only: the couple sets all three times in the sheet's Settings tab
// and every sync replaces these values.
const DEFAULT_CAMERA_OPEN = WEDDING_START - 30*60*1000;
const DEFAULT_ALBUM_REVEAL = WEDDING_START;
// The reception is listed until 22:00, so the camera closes then by default.
const DEFAULT_CAMERA_CLOSE = WEDDING_START + 3*60*60*1000;
const EARLIEST_TIME = Date.parse('2026-01-01T00:00:00Z');
const LATEST_TIME = Date.parse('2100-01-01T00:00:00Z');
// Three independent times: uploads open, the album becomes visible, uploads
// stop. The album stays live while the camera is still open, so guests keep
// adding photos during the celebration; the camera may also stop before the
// album is revealed. `closeAt` may be left out by an older sheet; then the
// camera stays open for the three-hour reception after the reveal instead of
// slamming shut the moment the album opens, which was the old behaviour.
const REVEAL_TO_CLOSE = 3*60*60*1000;
function parseSchedule(value) {
  if (!value || typeof value!=='object') return null;
  const openAt=Date.parse(value.openAt), revealAt=Date.parse(value.revealAt);
  const closeAt=value.closeAt===undefined||value.closeAt===null||value.closeAt===''?revealAt+REVEAL_TO_CLOSE:Date.parse(value.closeAt);
  if (!Number.isFinite(openAt)||!Number.isFinite(revealAt)||!Number.isFinite(closeAt)||openAt<EARLIEST_TIME||revealAt>LATEST_TIME||closeAt>LATEST_TIME||revealAt<openAt||closeAt<openAt) throw Error('Invalid camera schedule');
  return {openAt,revealAt,closeAt};
}
async function cameraSchedule(env) {
  const row=await env.DB.prepare('SELECT camera_open_at,album_reveal_at FROM camera_schedule WHERE id=1').first();
  if(!row) return {openAt:DEFAULT_CAMERA_OPEN,revealAt:DEFAULT_ALBUM_REVEAL,closeAt:DEFAULT_CAMERA_CLOSE};
  // The close time lives in its own table so an existing database gains it
  // without an ALTER TABLE; a missing row keeps the camera open until the
  // default end of the evening instead of closing at the reveal.
  const closing=await env.DB.prepare('SELECT camera_close_at FROM camera_close WHERE id=1').first();
  return {openAt:row.camera_open_at,revealAt:row.album_reveal_at,closeAt:closing?closing.camera_close_at:row.album_reveal_at+REVEAL_TO_CLOSE};
}
// An explicit couple action wins over the schedule. Without one, the album
// opens by itself at the configured time and stays live after the camera
// closes, because a revealed album is not a closing action.
async function albumRevealed(env,schedule) {
  const override=await env.DB.prepare('SELECT mode FROM camera_reveal_override WHERE id=1').first();
  if(override) return override.mode==='open';
  const legacy=await env.DB.prepare('SELECT revealed FROM camera_state WHERE id=1').first();
  return Boolean(legacy?.revealed)||Date.now()>=schedule.revealAt;
}
// Uploads stop at the close time, which is independent of the album reveal.
// `open` and `auto` overrides govern the album only, so a couple can hide the
// album without re-opening the camera, and the camera still closes on time.
function cameraClosed(schedule) {
  return Date.now()>=schedule.closeAt;
}
// ---- Wishlist ------------------------------------------------------------
// The wishlist is the one part of the sheet the couple manages most often, and
// every claim used to be a round trip to Apps Script plus a full re-sync. It
// now lives in D1. `wishlist_config.source` says who owns it: while it is
// 'sheet' the sync mirrors the tab and the page keeps claiming through Apps
// Script, so deploying changes nothing; taking it over is one dashboard click.
async function wishlistSource(env) {
  try {
    const row=await env.DB.prepare('SELECT source FROM wishlist_config WHERE id=1').first();
    return row?.source==='edge'?'edge':'sheet';
  } catch { return 'sheet'; }
}
// True when the wishlist tables exist. A database that has not run the new
// schema yet keeps the old mirror-only behaviour instead of failing.
async function wishlistReady(env) {
  try { await env.DB.prepare('SELECT 1 FROM wishlist_config LIMIT 1').first(); return true; }
  catch { return false; }
}
function safeImageUrl(value) {
  const url=String(value||'').trim();
  return /^https:\/\/[^\s]+$/i.test(url)&&url.length<=1000?url:'';
}
function safeLinkUrl(value) {
  const url=String(value||'').trim();
  try {
    const parsed=new URL(url);
    if(!/^https?:$/.test(parsed.protocol)) return '';
    return parsed.href.slice(0,1000);
  } catch { return ''; }
}
function wishlistId(value) {
  return String(value||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48);
}
// One shared shape for the guest route and the dashboard. `mine` is decided by
// the caller's own code hash, so the raw invitation code never reaches the row.
// `imagePath` says the Worker holds a resized copy; without it the guest page
// falls back to the original URL, so a half-migrated list still shows pictures.
// The `v` suffix moves with the copy: the route is cached for a year, so a
// replaced picture must arrive as a different URL or phones keep the old one.
function publicWishlistItem(item,hash,hasImage) {
  return {id:item.id,name:item.name,description:item.description,image:item.image,
    link:item.link,price:item.price,
    imagePath:hasImage?`/wishlist/image/${encodeURIComponent(item.id)}?v=${item.imageUpdatedAt||0}`:'',
    claimed:Boolean(item.claimed_by_hash),
    mine:Boolean(item.claimed_by_hash)&&item.claimed_by_hash===hash};
}
// A copy only counts while it was made from the URL the item still points at.
// The sheet can change a picture behind the dashboard's back, and the guest
// page must then show the sheet's new link rather than our stale copy.
function hasFreshCopy(item) {
  return Boolean(item.display_key)&&(item.sourceUrl||'')===(item.image||'');
}
async function readWishlist(env,hash) {
  const rows=await env.DB.prepare(`SELECT w.id,w.name,w.description,w.image,w.link,w.price,w.claimed_by_hash,
      i.display_key,i.source_url AS sourceUrl,i.updated_at AS imageUpdatedAt
    FROM wishlist_items w LEFT JOIN wishlist_images i ON i.item_id=w.id
    WHERE w.hidden=0 ORDER BY w.sort, w.name`).all();
  return (rows.results||[]).map(item=>publicWishlistItem(item,hash,hasFreshCopy(item)));
}
// Blocks plain-text addresses, localhost and the private ranges a shop link
// should never point at. Workers cannot reach most of these anyway, but a
// pasted or sheet-imported URL is untrusted enough to check on purpose.
function isPrivateHost(hostname) {
  const host=hostname.toLowerCase().replace(/^\[|\]$/g,'');
  if(!host||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.internal')) return true;
  if(/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a,b]=host.split('.').map(Number);
    return a===0||a===10||a===127||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127);
  }
  return host==='::1'||host.startsWith('fc')||host.startsWith('fd')||host.startsWith('fe80');
}
// One download path for both the canvas route and the fallback copy route, so
// the size, type and timeout limits cannot drift apart.
async function fetchWishlistImage(url) {
  let parsed;
  try {parsed=new URL(url);} catch {return {error:'That address is not a link',status:400};}
  if(!/^https?:$/.test(parsed.protocol)) return {error:'Only HTTPS image links are supported',status:400};
  if(isPrivateHost(parsed.hostname)) return {error:'That address points at a private network',status:400};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try {
    const upstream=await fetch(parsed.href,{redirect:'follow',signal:controller.signal,
      headers:{Accept:'image/webp,image/jpeg,image/png,image/*;q=0.8','User-Agent':'wedding-invitation/1.0 (+wishlist image copy)'}});
    if(!upstream.ok) return {error:`The link answered HTTP ${upstream.status}`,status:502};
    const type=(upstream.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
    if(!/^image\/(webp|jpeg|png)$/.test(type)) return {error:`The link returned ${type||'no content type'}, not an image`,status:415};
    const data=await upstream.arrayBuffer();
    if(!data.byteLength) return {error:'That image was empty',status:415};
    if(data.byteLength>8*1024*1024) return {error:'Image must be under 8 MB',status:413};
    return {data,type};
  } catch(error) {
    return {error:error?.name==='AbortError'?'That image took too long to download':'That image could not be downloaded',status:502};
  } finally { clearTimeout(timer); }
}
// Keeps one copy per gift. The key carries the upload time so a replaced
// picture gets a new URL and no cache keeps serving the old one; the previous
// object is removed so a resize cycle does not pile up in R2.
async function storeWishlistImage(env,id,sourceUrl,data,type,width=0,height=0) {
  let previous=null;
  try {previous=await env.DB.prepare('SELECT display_key FROM wishlist_images WHERE item_id=?').bind(id).first();}
  catch{return {error:'Run the updated schema.sql first',status:503};}
  const key=`wishlist/${id}/${Date.now()}.webp`;
  await env.PHOTOS.put(key,data,{httpMetadata:{contentType:type}});
  await env.DB.prepare(`INSERT INTO wishlist_images(item_id,source_url,original_key,display_key,content_type,byte_size,width,height,updated_at)
    VALUES(?,?,'',?,?,?,?,?,?)
    ON CONFLICT(item_id) DO UPDATE SET source_url=excluded.source_url,display_key=excluded.display_key,
      content_type=excluded.content_type,byte_size=excluded.byte_size,width=excluded.width,height=excluded.height,updated_at=excluded.updated_at`)
    .bind(id,sourceUrl||'',key,type,data.byteLength,width,height,Date.now()).run();
  if(previous?.display_key&&previous.display_key!==key) {
    try {await env.PHOTOS.delete(previous.display_key);} catch {}
  }
  return {byteSize:data.byteLength};
}
// Rewrites the local copy from one snapshot. Rows the sheet dropped are
// removed; claims come from the sheet, because that is who owns them until the
// takeover. Guards on the snapshot version keep a late sync from undoing a
// newer one, exactly like the guest table.
function mirrorWishlistStatements(env,items,version) {
  const condition='NOT EXISTS (SELECT 1 FROM sync_state WHERE id=1 AND source_version>?)';
  const payload=JSON.stringify(items);
  return [
    env.DB.prepare(`DELETE FROM wishlist_items WHERE ${condition}
      AND id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))`).bind(version,payload),
    // Only a row that differs is written, so a sync with an unchanged Wishlist
    // tab costs no writes beyond the liveness row.
    env.DB.prepare(`INSERT INTO wishlist_items(id,name,description,image,link,price,hidden,sort,created_at,updated_at,claimed_by_hash,claim_id,claimed_at)
      SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.description'),json_extract(value,'$.image'),
        json_extract(value,'$.link'),json_extract(value,'$.price'),json_extract(value,'$.hidden'),json_extract(value,'$.sort'),?,?,json_extract(value,'$.claimedByHash'),'',NULL
      FROM json_each(?) WHERE ${condition}
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,image=excluded.image,link=excluded.link,
        price=excluded.price,hidden=excluded.hidden,sort=excluded.sort,updated_at=excluded.updated_at,claimed_by_hash=excluded.claimed_by_hash
      WHERE ${condition}
        AND (wishlist_items.name<>excluded.name OR wishlist_items.description<>excluded.description
          OR wishlist_items.image<>excluded.image OR wishlist_items.link<>excluded.link
          OR wishlist_items.price<>excluded.price OR wishlist_items.hidden<>excluded.hidden
          OR wishlist_items.sort<>excluded.sort OR wishlist_items.claimed_by_hash<>excluded.claimed_by_hash)`)
      .bind(Date.now(),Date.now(),payload,version,version)
  ];
}
// Orphaned copies come from a sheet sync that dropped a row, or a gift removed
// before its picture was cleaned up. Left alone they keep paying for R2 storage,
// so each sync sweeps a bounded batch of them.
async function pruneWishlistImages(env) {
  let rows;
  try {
    rows=await env.DB.prepare(`SELECT i.item_id AS itemId,i.display_key AS displayKey
      FROM wishlist_images i LEFT JOIN wishlist_items w ON w.id=i.item_id
      WHERE w.id IS NULL LIMIT 50`).all();
  } catch { return; }
  for(const row of rows.results||[]) {
    try {await env.DB.prepare('DELETE FROM wishlist_images WHERE item_id=?').bind(row.itemId).run();} catch {}
    if(row.displayKey) {try {await env.PHOTOS.delete(row.displayKey);} catch {}}
  }
}
// Claims and releases are single conditional statements, so two guests racing
// for the last kettle cannot both win and a retried request is a no-op rather
// than an error.
async function changeWishlistClaim(env,hash,id,release,claimId) {
  const item=await env.DB.prepare('SELECT id,name,claimed_by_hash FROM wishlist_items WHERE id=? AND hidden=0').bind(id).first();
  if(!item) return {ok:false,reason:'missing'};
  const now=Date.now();
  if(release) {
    if(item.claimed_by_hash&&item.claimed_by_hash!==hash) return {ok:false,reason:'other'};
    await env.DB.prepare("UPDATE wishlist_items SET claimed_by_hash='',claim_id='',claimed_at=NULL,updated_at=? WHERE id=? AND claimed_by_hash=?").bind(now,id,hash).run();
    return {ok:true,id:item.id,name:item.name,claimed:false};
  }
  if(item.claimed_by_hash===hash) return {ok:true,id:item.id,name:item.name,claimed:true};
  if(item.claimed_by_hash) return {ok:false,reason:'other'};
  const result=await env.DB.prepare("UPDATE wishlist_items SET claimed_by_hash=?,claim_id=?,claimed_at=?,updated_at=? WHERE id=? AND claimed_by_hash=''").bind(hash,claimId,now,now,id).run();
  if(!result.meta?.changes) return {ok:false,reason:'other'};
  return {ok:true,id:item.id,name:item.name,claimed:true};
}
// ---- Wishes --------------------------------------------------------------
// Words of Love follows the wishlist: while `wishes_config.source` is 'sheet'
// the Wishes tab is mirrored here on every sync and the page keeps saving
// through Apps Script, so deploying changes nothing for guests. Taking it over
// is one dashboard click, after which this table is the guestbook.
async function wishesSource(env) {
  try {
    const row=await env.DB.prepare('SELECT source FROM wishes_config WHERE id=1').first();
    return row?.source==='edge'?'edge':'sheet';
  } catch { return 'sheet'; }
}
// One wish per invitation: the code hash is the primary key, so an edit updates
// the row. `hidden` is the sheet's Hide column and survives an edit.
function mirrorWishesStatements(env,wishes,version) {
  const condition='NOT EXISTS (SELECT 1 FROM sync_state WHERE id=1 AND source_version>?)';
  const payload=JSON.stringify(wishes);
  return [
    env.DB.prepare(`DELETE FROM wishes WHERE ${condition}
      AND code_hash NOT IN (SELECT json_extract(value,'$.codeHash') FROM json_each(?))`).bind(version,payload),
    // Only rows that differ are written, so an unchanged guestbook costs no
    // writes beyond the liveness row.
    env.DB.prepare(`INSERT INTO wishes(code_hash,name,message,submitted_at,updated_at,hidden)
      SELECT json_extract(value,'$.codeHash'),json_extract(value,'$.name'),json_extract(value,'$.message'),
        json_extract(value,'$.submittedAt'),?,json_extract(value,'$.hidden')
      FROM json_each(?) WHERE ${condition}
      ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,message=excluded.message,
        submitted_at=excluded.submitted_at,updated_at=excluded.updated_at,hidden=excluded.hidden
      WHERE ${condition} AND (wishes.name<>excluded.name OR wishes.message<>excluded.message
        OR wishes.submitted_at<>excluded.submitted_at OR wishes.hidden<>excluded.hidden)`)
      .bind(Date.now(),payload,version,version)
  ];
}
// The public feed: hidden rows never leave the database, newest first. Paged
// because the guestbook grows all engagement and a phone should not download
// every message to show ten.
async function readWishesPage(env,limit,offset) {
  const total=Number((await env.DB.prepare('SELECT count(*) AS n FROM wishes WHERE hidden=0').first())?.n)||0;
  const rows=await env.DB.prepare(`SELECT name,message,submitted_at FROM wishes WHERE hidden=0
    ORDER BY submitted_at DESC LIMIT ? OFFSET ?`).bind(limit,offset).all();
  const wishes=(rows.results||[]).map(row=>({name:row.name,message:row.message,submittedAt:new Date(row.submitted_at).toISOString()}));
  return {wishes,total,hasMore:offset+wishes.length<total};
}
function wishPageSize(value) {
  const size=Number(value);
  return Math.min(Math.max(Number.isFinite(size)&&size>0?Math.floor(size):10,1),50);
}
// The guest's own wish, including one the couple hid: a hidden message still
// belongs to its author, who can edit it but not see it in the public feed.
async function readOwnWish(env,hash) {
  const row=await env.DB.prepare('SELECT name,message,submitted_at FROM wishes WHERE code_hash=?').bind(hash).first();
  return row?{name:row.name,message:row.message,submittedAt:new Date(row.submitted_at).toISOString()}:null;
}
// Both guest wish routes need the same check: the code is real, not revoked and
// the mirror is fresh. The name comes from D1, never from the request body.
async function guestByCode(env,code) {
  const hash=await sha256(code);
  const row=await env.DB.prepare('SELECT s.synced_at,g.name,g.revoked FROM sync_state s LEFT JOIN guests g ON g.code_hash=? WHERE s.id=1').bind(hash).first();
  if(!row||Date.now()-row.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000) return {stale:true};
  if(!row.name||row.revoked) return {invalid:true};
  return {hash,name:row.name};
}
function safeWishMessage(value) {
  return String(value??'').trim().slice(0,300);
}
// ---- Guest list ----------------------------------------------------------
// The last part of the sheet to move. `guests_config.source` says who owns the
// list: while it is 'sheet' every sync mirrors the Guests tab and the page keeps
// RSVPing through Apps Script, so deploying changes nothing. 'edge' makes D1 the
// list and takes the RSVPs with it, because an RSVP needs a guest the database
// already knows: the sheet's lookup cannot find one it has never been told about.
const EVENT_KEYS = new Set(['both','holy-matrimony','reception']);
const RSVP_EVENT_LABELS = {'both':'Holy Matrimony + Reception','holy-matrimony':'Holy Matrimony only','reception':'Reception only'};
// One person in a party brings twelve photos, the same quota the sheet's
// calculated column used for the camera.
const EXPOSURES_PER_GUEST = 12;

async function guestsSource(env) {
  try {
    const row=await env.DB.prepare('SELECT source FROM guests_config WHERE id=1').first();
    return row?.source==='edge'?'edge':'sheet';
  } catch { return 'sheet'; }
}
// A database that has not run the newest schema keeps the mirror-only behaviour.
async function guestListReady(env) {
  try { await env.DB.prepare('SELECT 1 FROM guests_config LIMIT 1').first(); return true; }
  catch { return false; }
}
// Codes land in links people read aloud and type by hand, so the alphabet leaves
// out the letters and digits that look alike.
const CODE_ALPHABET='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newGuestCode(length=10) {
  const bytes=crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes,byte=>CODE_ALPHABET[byte%CODE_ALPHABET.length]).join('');
}
function guestCode(value) {
  const code=String(value??'').trim();
  return /^[a-zA-Z0-9]{8,64}$/.test(code)?code:'';
}
function guestName(value) { return String(value??'').trim().slice(0,100); }
function guestLanguage(value) { return String(value??'').trim().toLowerCase()==='id'?'id':'en'; }
function guestCategory(value) { return String(value??'').trim().slice(0,40); }
function smallCount(value,fallback=0) {
  const number=Math.floor(Number(value));
  return Number.isFinite(number)?Math.max(0,Math.min(number,100)):fallback;
}
async function readRsvp(env,hash) {
  const row=await env.DB.prepare('SELECT attendance,guests,events,message,submitted_at FROM rsvp_responses WHERE code_hash=?').bind(hash).first();
  if(!row) return null;
  return {attendance:row.attendance,guests:row.guests,events:row.events,message:row.message,submittedAt:new Date(row.submitted_at).toISOString()};
}
// The shared part of a verified guest's page: the wishlist, the gift methods and
// the saved RSVP. /invite and /rsvp?action=guest answer the same shape, so an
// older cached page still finds its answer when the guest list has moved here.
async function invitePayload(env,code) {
  const hash=await sha256(code);
  let row;
  try {
    row=await env.DB.prepare('SELECT s.synced_at,g.name,g.max_guests,g.revoked,c.gifts,c.wishlist FROM sync_state s LEFT JOIN guests g ON g.code_hash=? LEFT JOIN content c ON c.id=1 WHERE s.id=1').bind(hash).first();
  } catch { return {unavailable:true}; }
  if(!row || !row.gifts || Date.now()-row.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000) return {unavailable:true};
  if(!row.name || row.revoked) return {invalid:true};
  const source=await wishlistSource(env);
  const wishesOwner=await wishesSource(env);
  const guestsOwner=await guestsSource(env);
  let ownWishRow=null;
  if(wishesOwner==='edge') { try { ownWishRow=await readOwnWish(env,hash); } catch { ownWishRow=null; } }
  let response=null;
  if(guestsOwner==='edge') { try { response=await readRsvp(env,hash); } catch { response=null; } }
  const base={guest:{name:row.name,maxGuests:row.max_guests},gifts:JSON.parse(row.gifts),wishesSource:wishesOwner,
    guestsSource:guestsOwner,rsvpSource:guestsOwner,wish:ownWishRow,response};
  if(source==='edge') {
    let wishlist;
    try { wishlist=await readWishlist(env,hash); }
    catch { return {unavailable:true}; }
    return {...base,wishlist,source};
  }
  let wishlist;
  try {wishlist=JSON.parse(row.wishlist);}catch{return {unavailable:true};}
  if(!Array.isArray(wishlist)) return {unavailable:true};
  wishlist=wishlist.filter(item=>item&&item.hidden!==true).map(item=>({
    id:item.id,name:item.name,description:item.description,image:item.image,
    link:item.link,price:item.price,claimed:Boolean(item.claimed),
    mine:Boolean(item.claimedByHash)&&item.claimedByHash===hash
  }));
  return {...base,wishlist,source:'sheet'};
}
// The dashboard's list: the whitelist plus the planning columns and the answer
// each guest gave. Paged because the couple scrolls it on a phone.
async function readGuestList(env,{offset,limit,search,status}) {
  const term=`%${String(search||'').replace(/[%_]/g,'').slice(0,60)}%`;
  // The dashboard filters by answer, which the summary counts too: who is
  // coming, who said no, and who still owes an answer.
  const clauses=['(g.name LIKE ? OR d.code LIKE ? OR d.category LIKE ?)'];
  const args=[term,term,term];
  // Revoked rows are hidden from the default roster: the sheet's code formula
  // fills blank rows with a code but no name, and those arrive as "Invalid
  // invitation". They stay reachable through the Revoked filter.
  if(status==='revoked') clauses.push('g.revoked=1');
  else {
    clauses.push('g.revoked=0');
    if(status==='attending') clauses.push("r.attendance='attending'");
    else if(status==='declined') clauses.push("r.attendance='not-attending'");
    else if(status==='waiting') clauses.push('r.code_hash IS NULL');
  }
  const where=clauses.join(' AND ');
  const total=Number((await env.DB.prepare(`SELECT count(*) AS n FROM guests g LEFT JOIN guest_details d ON d.code_hash=g.code_hash LEFT JOIN rsvp_responses r ON r.code_hash=g.code_hash WHERE ${where}`).bind(...args).first())?.n)||0;
  const rows=await env.DB.prepare(`SELECT g.code_hash AS codeHash,g.name,g.max_guests AS maxGuests,g.revoked,
      d.code,d.category,d.lang,d.likely_not AS likelyNot,d.definitely_not AS definitelyNot,
      d.shared,
      r.attendance,r.guests AS rsvpGuests,r.events AS rsvpEvents,r.submitted_at AS rsvpAt
    FROM guests g LEFT JOIN guest_details d ON d.code_hash=g.code_hash
    LEFT JOIN rsvp_responses r ON r.code_hash=g.code_hash
    WHERE ${where}
    ORDER BY g.name COLLATE NOCASE, g.code_hash LIMIT ? OFFSET ?`).bind(...args,limit,offset).all();
  return {total,guests:(rows.results||[]).map(row=>({
    codeHash:row.codeHash,name:row.name,maxGuests:row.maxGuests,revoked:Boolean(row.revoked),
    code:row.code||'',category:row.category||'',lang:row.lang||'en',
    likelyNot:row.likelyNot||0,definitelyNot:row.definitelyNot||0,
    shared:Boolean(row.shared),
    rsvp:row.attendance?{attendance:row.attendance,guests:row.rsvpGuests,events:row.rsvpEvents,submittedAt:new Date(row.rsvpAt).toISOString()}:null
  }))};
}
// The planning numbers from the sheet's own summary tables, computed here so the
// guest list can leave the spreadsheet without losing them. "Possible" subtracts
// the definite refusals, then the couple's own likely-not estimate, exactly the
// way the sheet's columns did.
async function readGuestSummary(env) {
  // The two summary tables the couple already read in the spreadsheet: the
  // planning table by side, and the RSVP rates per side. "Expected" is the
  // sheet's manual estimate (seats minus likely-not and definitely-not) taken
  // over the invitations that have answered, so it uses those same estimates.
  const categories=await env.DB.prepare(`SELECT CASE WHEN trim(d.category)='' THEN '-' ELSE trim(d.category) END AS category,
      count(*) AS invitations,sum(g.max_guests) AS people,
      sum(d.likely_not) AS likelyNot,sum(d.definitely_not) AS definitelyNot,
      coalesce(sum(CASE WHEN d.shared=1 THEN 1 ELSE 0 END),0) AS shared,
      coalesce(sum(CASE WHEN r.code_hash IS NOT NULL THEN 1 ELSE 0 END),0) AS responses,
      coalesce(sum(CASE WHEN r.attendance='attending' THEN r.guests ELSE 0 END),0) AS attending,
      coalesce(sum(CASE WHEN r.code_hash IS NOT NULL THEN g.max_guests ELSE 0 END),0) AS respondedMax,
      coalesce(sum(CASE WHEN r.code_hash IS NOT NULL THEN max(g.max_guests-coalesce(d.likely_not,0)-coalesce(d.definitely_not,0),0) ELSE 0 END),0) AS respondedExpected
    FROM guests g LEFT JOIN guest_details d ON d.code_hash=g.code_hash
    LEFT JOIN rsvp_responses r ON r.code_hash=g.code_hash
    WHERE g.revoked=0 GROUP BY 1 ORDER BY 1 COLLATE NOCASE`).all();
  const rows=(categories.results||[]).map(row=>{
    const people=Number(row.people)||0, definitely=Number(row.definitelyNot)||0, likely=Number(row.likelyNot)||0;
    const possible=Math.max(people-definitely,0);
    return {category:row.category,invitations:Number(row.invitations)||0,people,likelyNot:likely,definitelyNot:definitely,
      possible,minusLikely:Math.max(possible-likely,0),
      shared:Number(row.shared)||0,responses:Number(row.responses)||0,attending:Number(row.attending)||0,
      respondedMax:Number(row.respondedMax)||0,respondedExpected:Number(row.respondedExpected)||0};
  });
  const total=rows.reduce((acc,row)=>({
    invitations:acc.invitations+row.invitations,people:acc.people+row.people,
    likelyNot:acc.likelyNot+row.likelyNot,definitelyNot:acc.definitelyNot+row.definitelyNot,
    possible:acc.possible+row.possible,minusLikely:acc.minusLikely+row.minusLikely,
    shared:acc.shared+row.shared,responses:acc.responses+row.responses,attending:acc.attending+row.attending,
    respondedMax:acc.respondedMax+row.respondedMax,respondedExpected:acc.respondedExpected+row.respondedExpected
  }),{invitations:0,people:0,likelyNot:0,definitelyNot:0,possible:0,minusLikely:0,
    shared:0,responses:0,attending:0,respondedMax:0,respondedExpected:0});
  const rsvp=await env.DB.prepare(`SELECT count(*) AS responses,
      coalesce(sum(CASE WHEN r.attendance='attending' THEN r.guests ELSE 0 END),0) AS attending,
      coalesce(sum(CASE WHEN r.attendance='attending' AND r.events IN ('both','reception') THEN r.guests ELSE 0 END),0) AS reception,
      coalesce(sum(CASE WHEN r.attendance='attending' AND r.events IN ('both','holy-matrimony') THEN r.guests ELSE 0 END),0) AS holyMat,
      coalesce(sum(CASE WHEN r.attendance='not-attending' THEN 1 ELSE 0 END),0) AS declined
    FROM rsvp_responses r JOIN guests g ON g.code_hash=r.code_hash
    WHERE g.revoked=0`).first();
  return {categories:rows,total,
    rsvp:{responses:Number(rsvp?.responses)||0,attending:Number(rsvp?.attending)||0,
      reception:Number(rsvp?.reception)||0,holyMat:Number(rsvp?.holyMat)||0,declined:Number(rsvp?.declined)||0,
      awaiting:Math.max(total.invitations-(Number(rsvp?.responses)||0),0)}};
}
// One conditional write per RSVP. A retried submit carries the same request ID
// and reads the stored answer back instead of writing a second one.
async function saveGuestRsvp(env,{hash,name,attendance,guests,events,message,requestId,maxGuests}) {
  const existing=await env.DB.prepare('SELECT request_id,attendance,guests,events,submitted_at FROM rsvp_responses WHERE code_hash=?').bind(hash).first();
  if(existing&&existing.request_id&&existing.request_id===requestId) {
    return {ok:true,updated:existing.attendance!==attendance||existing.guests!==guests||existing.events!==events,
      submittedAt:new Date(existing.submitted_at).toISOString(),recovered:true};
  }
  const now=Date.now();
  const party=attendance==='attending'?guests:0;
  const event=attendance==='attending'?events:'';
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO rsvp_responses(code_hash,name,attendance,guests,events,message,request_id,submitted_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,attendance=excluded.attendance,guests=excluded.guests,
        events=excluded.events,message=excluded.message,request_id=excluded.request_id,updated_at=excluded.updated_at`)
      .bind(hash,name,attendance,party,event,String(message||'').slice(0,500),requestId,now,now),
    // The camera quota follows the answer: an attending party of two unlocks
    // twenty-four photos, a decline closes it.
    env.DB.prepare('UPDATE guests SET camera_exposures=? WHERE code_hash=?')
      .bind(Math.min(party,maxGuests)*EXPOSURES_PER_GUEST,hash)
  ]);
  return {ok:true,updated:Boolean(existing),submittedAt:new Date(now).toISOString()};
}
// While the sheet owns the list these rows are a copy of the Guests and RSVP
// tabs; the dashboard reads them and a takeover needs no import.
function mirrorGuestStatements(env,guests,rsvp,version) {
  const condition='NOT EXISTS (SELECT 1 FROM sync_state WHERE id=1 AND source_version>?)';
  const payload=JSON.stringify(guests);
  const now=Date.now();
  const statements=[
    env.DB.prepare(`DELETE FROM guests WHERE ${condition}
      AND code_hash NOT IN (SELECT json_extract(value,'$.codeHash') FROM json_each(?))`).bind(version,payload),
    env.DB.prepare(`INSERT INTO guests(code_hash,name,max_guests,camera_exposures,revoked)
      SELECT json_extract(value,'$.codeHash'),json_extract(value,'$.name'),json_extract(value,'$.maxGuests'),
        json_extract(value,'$.cameraExposures'),json_extract(value,'$.revoked')
      FROM json_each(?) WHERE ${condition}
      ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,max_guests=excluded.max_guests,
        camera_exposures=excluded.camera_exposures,revoked=excluded.revoked
      WHERE ${condition} AND (guests.name<>excluded.name OR guests.max_guests<>excluded.max_guests
        OR guests.camera_exposures<>excluded.camera_exposures OR guests.revoked<>excluded.revoked)`).bind(payload,version,version),
    env.DB.prepare(`DELETE FROM guest_details WHERE ${condition}
      AND code_hash NOT IN (SELECT json_extract(value,'$.codeHash') FROM json_each(?))`).bind(version,payload),
    env.DB.prepare(`INSERT INTO guest_details(code_hash,code,category,lang,likely_not,definitely_not,shared,created_at,updated_at)
      SELECT json_extract(value,'$.codeHash'),json_extract(value,'$.code'),json_extract(value,'$.category'),
        json_extract(value,'$.lang'),json_extract(value,'$.likelyNot'),json_extract(value,'$.definitelyNot'),
        json_extract(value,'$.shared'),?,?
      FROM json_each(?) WHERE ${condition}
      ON CONFLICT(code_hash) DO UPDATE SET code=excluded.code,category=excluded.category,lang=excluded.lang,
        likely_not=excluded.likely_not,definitely_not=excluded.definitely_not,
        shared=excluded.shared,updated_at=excluded.updated_at
      WHERE ${condition} AND (guest_details.code<>excluded.code OR guest_details.category<>excluded.category
        OR guest_details.lang<>excluded.lang OR guest_details.likely_not<>excluded.likely_not
        OR guest_details.definitely_not<>excluded.definitely_not
        OR guest_details.shared<>excluded.shared)`).bind(now,now,payload,version,version)
  ];
  // `null` means the spreadsheet predates the RSVP snapshot, which must leave
  // the mirrored answers alone instead of reading as "nobody answered".
  if(Array.isArray(rsvp)) {
    const rsvpPayload=JSON.stringify(rsvp);
    statements.push(
      env.DB.prepare(`DELETE FROM rsvp_responses WHERE ${condition}
        AND code_hash NOT IN (SELECT json_extract(value,'$.codeHash') FROM json_each(?))`).bind(version,rsvpPayload),
      env.DB.prepare(`INSERT INTO rsvp_responses(code_hash,name,attendance,guests,events,message,request_id,submitted_at,updated_at)
        SELECT json_extract(value,'$.codeHash'),json_extract(value,'$.name'),json_extract(value,'$.attendance'),
          json_extract(value,'$.guests'),coalesce(json_extract(value,'$.events'),''),coalesce(json_extract(value,'$.message'),''),
          '',json_extract(value,'$.submittedAt'),?
        FROM json_each(?) WHERE ${condition}
        ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,attendance=excluded.attendance,guests=excluded.guests,
          events=excluded.events,message=excluded.message,submitted_at=excluded.submitted_at,updated_at=excluded.updated_at
        WHERE ${condition} AND (rsvp_responses.name<>excluded.name OR rsvp_responses.attendance<>excluded.attendance
          OR rsvp_responses.guests<>excluded.guests OR rsvp_responses.events<>excluded.events
          OR rsvp_responses.message<>excluded.message OR rsvp_responses.submitted_at<>excluded.submitted_at)`).bind(now,rsvpPayload,version,version)
    );
  }
  return statements;
}
export async function sha256(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))), b=>b.toString(16).padStart(2,'0')).join('');
}
export function validateSnapshot(body) {
  if (!body || !Array.isArray(body.guests) || body.guests.length>10000 || !Number.isSafeInteger(body.version)) throw Error('Invalid snapshot');
  if (!Array.isArray(body.gifts) || !Array.isArray(body.wishlist)) throw Error('Invalid content');
  if (body.gifts.length>200 || body.wishlist.length>1000) throw Error('Invalid content');
  if (body.wishes!==undefined&&(!Array.isArray(body.wishes)||body.wishes.length>5000)) throw Error('Invalid wishes');
  if (body.rsvp!==undefined&&(!Array.isArray(body.rsvp)||body.rsvp.length>5000)) throw Error('Invalid rsvp');
  const seen=new Set();
  const rsvpSeen=new Set();
  return {
    guests: body.guests.map(row=>{
      if (!row || !/^[a-f0-9]{64}$/.test(row.codeHash) || seen.has(row.codeHash) || typeof row.name!=='string' || !row.name.trim() || row.name.length>100 || !Number.isInteger(row.maxGuests) || row.maxGuests<1 || row.maxGuests>100 || typeof row.revoked!=='boolean') throw Error('Invalid guest row');
      seen.add(row.codeHash);
      if(row.cameraExposures!==undefined&&(!Number.isInteger(row.cameraExposures)||row.cameraExposures<0||row.cameraExposures>1200))throw Error('Invalid guest row');
      // The planning columns beside the whitelist are optional, so a sheet that
      // never had them keeps syncing with neutral defaults.
      const code=row.code===undefined||row.code===null?'':String(row.code);
      if(code&&!/^[a-zA-Z0-9]{8,64}$/.test(code)) throw Error('Invalid guest row');
      const likelyNot=row.likelyNot===undefined?0:row.likelyNot;
      const definitelyNot=row.definitelyNot===undefined?0:row.definitelyNot;
      if(!Number.isInteger(likelyNot)||likelyNot<0||likelyNot>100||!Number.isInteger(definitelyNot)||definitelyNot<0||definitelyNot>100) throw Error('Invalid guest row');
      return {codeHash:row.codeHash,name:row.name.trim(),maxGuests:row.maxGuests,cameraExposures:row.cameraExposures??0,revoked:row.revoked?1:0,
        code,category:row.category===undefined?'':String(row.category).slice(0,40),
        lang:row.lang==='id'?'id':'en',likelyNot,definitelyNot,shared:row.shared?1:0};
    }),
    // Gifts are built and sanitised by Apps Script. Only their size is bounded
    // here, so a broken sheet cannot bloat the edge copy.
    gifts: JSON.stringify(body.gifts),
    wishlist: JSON.stringify(body.wishlist),
    // The wishlist is additionally coerced into the shape the D1 mirror uses,
    // so taking the list over needs no manual import. An item the sheet
    // mangled is skipped instead of failing the whole snapshot.
    wishlistItems: sanitizeWishlist(body.wishlist),
    // `null` means the spreadsheet predates this part and sent nothing, so the
    // sync must not read that as "the couple deleted every wish".
    wishesSent: Array.isArray(body.wishes),
    wishes: Array.isArray(body.wishes) ? sanitizeWishes(body.wishes) : null,
    // Same rule for the RSVP tab: a sheet without it leaves the mirror alone.
    rsvpSent: Array.isArray(body.rsvp),
    rsvp: Array.isArray(body.rsvp) ? body.rsvp.flatMap(row=>{
      if(!row||!/^[a-f0-9]{64}$/.test(row.codeHash)||rsvpSeen.has(row.codeHash)) return [];
      const name=String(row.name??'').trim().slice(0,100);
      const attendance=row.attendance;
      if(!name||(attendance!=='attending'&&attendance!=='not-attending')) return [];
      const guests=Number(row.guests);
      if(!Number.isInteger(guests)||guests<0||guests>100) return [];
      const events=attendance==='attending'?(EVENT_KEYS.has(row.events)?row.events:''):'';
      if(attendance==='attending'&&!events) return [];
      const submittedAt=Date.parse(row.submittedAt);
      if(!Number.isFinite(submittedAt)||submittedAt<0) return [];
      rsvpSeen.add(row.codeHash);
      return [{codeHash:row.codeHash,name,attendance,guests,events,message:String(row.message??'').slice(0,500),submittedAt}];
    }) : null,
    camera: parseSchedule(body.camera)
  };
}
function sanitizeWishlist(items) {
  const seen=new Set();
  return items.flatMap((item,index)=>{
    if(!item||typeof item!=='object') return [];
    const id=String(item.id||'').trim().toLowerCase();
    if(!/^[a-z0-9_-]{1,64}$/.test(id)||seen.has(id)) return [];
    const name=String(item.name||'').trim().slice(0,100);
    if(!name) return [];
    seen.add(id);
    const claimedByHash=/^[a-f0-9]{64}$/.test(String(item.claimedByHash||''))?String(item.claimedByHash):'';
    return [{id,name,
      description:String(item.description||'').trim().slice(0,500),
      image:safeImageUrl(item.image),
      link:safeLinkUrl(item.link),
      price:String(item.price||'').trim().slice(0,40),
      hidden:item.hidden===true?1:0,
      sort:index,
      claimedByHash:item.claimed===false?'':claimedByHash}];
  });
}
// Wishes arrive from the private sheet with the guest code already hashed, so
// no raw invitation code ever leaves the spreadsheet. A row without a usable
// hash, name or message is skipped rather than failing the whole snapshot.
function sanitizeWishes(rows) {
  return rows.flatMap(row=>{
    if(!row||typeof row!=='object') return [];
    const codeHash=String(row.codeHash||'');
    if(!/^[a-f0-9]{64}$/.test(codeHash)) return [];
    const name=String(row.name||'').trim().slice(0,100);
    const message=String(row.message||'').trim().slice(0,300);
    if(!name||!message) return [];
    const submitted=Date.parse(row.submittedAt);
    return [{codeHash,name,message,
      submittedAt:Number.isFinite(submitted)?submitted:Date.now(),
      hidden:row.hidden===true?1:0}];
  });
}
async function authorized(request,secret) {
  if (!secret) return false;
  return await sha256(request.headers.get('Authorization')||'') === await sha256('Bearer '+secret);
}
// The album dashboard uses a fixed admin/password pair baked in here, so no
// Cloudflare credentials need to be configured for it. Both values are hashed
// before comparing so the check does not leak a matching prefix. The long-lived
// CAMERA_ADMIN_SECRET bearer still works for scripts.
const ADMIN_USER='admin';
const ADMIN_PASSWORD='password';
async function adminAuthorized(request,env) {
  if (await authorized(request,env.CAMERA_ADMIN_SECRET)) return true;
  const match=(request.headers.get('Authorization')||'').match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if(!match) return false;
  let decoded;
  try{decoded=atob(match[1]);}catch{return false;}
  const separator=decoded.indexOf(':');
  if(separator<0) return false;
  const user=decoded.slice(0,separator),password=decoded.slice(separator+1);
  return await sha256(user)===await sha256(ADMIN_USER)&&await sha256(password)===await sha256(ADMIN_PASSWORD);
}
export default {
  async fetch(request, env) {
    const path=new URL(request.url).pathname;
    if(request.method==='OPTIONS') return new Response(null,{status:204,headers});
    try {
      if(path==='/health' && request.method==='GET') {
        const state=await env.DB.prepare('SELECT synced_at,source_version FROM sync_state WHERE id=1').first();
        const schedule=await cameraSchedule(env);
        return reply({ok:true,ready:Boolean(state),syncedAt:state?new Date(state.synced_at).toISOString():null,sourceVersion:state?state.source_version:null,unlockAt:new Date(schedule.openAt).toISOString(),revealAt:new Date(schedule.revealAt).toISOString(),closeAt:new Date(schedule.closeAt).toISOString()});
      }
      if(path==='/camera/state'&&request.method==='GET'){
        const code=new URL(request.url).searchParams.get('code');
        if(typeof code!=='string'||!/^[a-zA-Z0-9]{8,64}$/.test(code))return reply({ok:false,error:'Invalid invitation'},400);
        const hash=await sha256(code);
        let row;
        try{row=await env.DB.prepare('SELECT g.max_guests,g.revoked,g.camera_exposures AS exposures,s.synced_at FROM guests g JOIN sync_state s ON s.id=1 WHERE g.code_hash=?').bind(hash).first();}catch{return reply({ok:false,unavailable:true},503);}
        if(!row){const sync=await env.DB.prepare('SELECT synced_at FROM sync_state WHERE id=1').first();if(!sync||Date.now()-sync.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000)return reply({ok:false,unavailable:true},503);return reply({ok:false,error:'Invalid invitation'},403);}
        if(Date.now()-row.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000)return reply({ok:false,unavailable:true},503);
        if(row.revoked)return reply({ok:false,error:'Invalid invitation'},403);
        const state=await env.DB.prepare('SELECT revealed FROM camera_state WHERE id=1').first();
        const schedule=await cameraSchedule(env);
        const revealed=await albumRevealed(env,schedule);
        // Once the album is live every uploaded photo shows up as it arrives;
        // moderation is a takedown, so a rejected photo is deleted and never
        // appears. Before the reveal a guest sees only their own photos.
        const photos=await env.DB.prepare(`SELECT id,created_at AS createdAt,status FROM camera_photos WHERE ${revealed?"status!='rejected'":"code_hash=? AND status!='rejected'"} ORDER BY created_at DESC`).bind(...(revealed?[]:[hash])).all();
        const unlocked=Date.now()>=schedule.openAt;
        const closed=cameraClosed(schedule);
        return reply({ok:true,guest:{maxGuests:row.max_guests},confirmed:Boolean(row.exposures),exposures:row.exposures||0,used:(await env.DB.prepare("SELECT count(*) AS n FROM camera_photos WHERE code_hash=? AND status!='rejected'").bind(hash).first()).n,revealed,unlocked,closed,unlockAt:new Date(schedule.openAt).toISOString(),revealAt:new Date(schedule.revealAt).toISOString(),closeAt:new Date(schedule.closeAt).toISOString(),photos:photos.results||[]});
      }
      if(path==='/camera/reveal'&&request.method==='POST'){
        const body=await request.json().catch(()=>null);
        if(!body||!['open','close','auto'].includes(body.action)||!await adminAuthorized(request,env))return reply({ok:false,error:'Unauthorized'},401);
        if(body.action==='auto')await env.DB.prepare('DELETE FROM camera_reveal_override WHERE id=1').run();
        else await env.DB.prepare('INSERT INTO camera_reveal_override(id,mode,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET mode=excluded.mode,updated_at=excluded.updated_at').bind(body.action==='open'?'open':'closed',Date.now()).run();
        const schedule=await cameraSchedule(env);
        return reply({ok:true,revealed:await albumRevealed(env,schedule),revealAt:new Date(schedule.revealAt).toISOString(),closed:cameraClosed(schedule),closeAt:new Date(schedule.closeAt).toISOString()});
      }
      if(path==='/camera/admin'&&request.method==='GET'){
        if(!await adminAuthorized(request,env))return reply({ok:false,error:'Unauthorized'},401);
        const schedule=await cameraSchedule(env);
        const override=await env.DB.prepare('SELECT mode FROM camera_reveal_override WHERE id=1').first();
        const photos=await env.DB.prepare('SELECT id,created_at AS createdAt,byte_size AS byteSize,status FROM camera_photos ORDER BY created_at DESC').all();
        return reply({ok:true,revealed:await albumRevealed(env,schedule),unlockAt:new Date(schedule.openAt).toISOString(),revealAt:new Date(schedule.revealAt).toISOString(),closeAt:new Date(schedule.closeAt).toISOString(),closed:cameraClosed(schedule),override:override?.mode||'auto',photos:photos.results||[]});
      }
      if(path==='/camera/admin/upload'&&request.method==='POST'){
        if(!await adminAuthorized(request,env))return reply({ok:false,error:'Unauthorized'},401);
        const type=request.headers.get('Content-Type')||'';
        if(!/^image\/(jpeg|png|webp)$/.test(type))return reply({ok:false,error:'Unsupported image type'},415);
        const data=await request.arrayBuffer();
        if(!data.byteLength||data.byteLength>12582912)return reply({ok:false,error:'Photo must be under 12 MB'},413);
        const id=crypto.randomUUID(),key='album/'+id;
        try{await env.PHOTOS.put(key,data,{httpMetadata:{contentType:type}});}
        catch{return reply({ok:false,error:'Could not store the photo'},503);}
        try{
          // Dashboard uploads join the album already approved, so they appear
          // as soon as the album is visible instead of waiting in moderation.
          await env.DB.prepare("INSERT INTO camera_photos(id,code_hash,object_key,content_type,byte_size,created_at,status) VALUES(?,?,?,?,?,?,'approved')").bind(id,ALBUM_ADMIN_OWNER,key,type,data.byteLength,Date.now()).run();
        }catch(error){
          await env.PHOTOS.delete(key);
          if(String(error).includes('exposure quota exhausted'))return reply({ok:false,error:'Run the updated schema.sql before using album uploads'},503);
          throw error;
        }
        return reply({ok:true,id});
      }
      if(path==='/camera/moderate'&&request.method==='POST'){
        const body=await request.json().catch(()=>null);
        if(!await adminAuthorized(request,env))return reply({ok:false,error:'Unauthorized'},401);
        if(!body||body.action!=='remove'||!/^([a-f0-9-]{36})$/.test(body.id||''))return reply({ok:false,error:'Invalid moderation request'},400);
        const object=await env.DB.prepare('SELECT object_key FROM camera_photos WHERE id=?').bind(body.id).first();
        if(!object)return reply({ok:false,error:'Photo not found'},404);
        await env.PHOTOS.delete(object.object_key);
        await env.DB.prepare('DELETE FROM camera_photos WHERE id=?').bind(body.id).run();
        return reply({ok:true});
      }
      if(path==='/camera/upload'&&request.method==='POST'){
        const code=request.headers.get('X-Invitation-Code')||'';
        if(!/^[a-zA-Z0-9]{8,64}$/.test(code))return reply({ok:false,error:'Invalid invitation'},400);
        const hash=await sha256(code),guest=await env.DB.prepare('SELECT g.camera_exposures,g.revoked,s.synced_at FROM guests g JOIN sync_state s ON s.id=1 WHERE g.code_hash=?').bind(hash).first();
        if(!guest||Date.now()-guest.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000)return reply({ok:false,error:'Invitation data unavailable'},503);
        if(guest.revoked)return reply({ok:false,error:'Invalid invitation'},403);
        const schedule=await cameraSchedule(env);
        if(Date.now()<schedule.openAt)return reply({ok:false,error:'The wedding camera opens 30 minutes before the celebration'},423);
        if(!guest.camera_exposures)return reply({ok:false,error:'RSVP required before using the camera'},403);
        if(cameraClosed(schedule))return reply({ok:false,error:'The wedding camera is closed'},409);
        const type=request.headers.get('Content-Type')||'';
        if(!/^image\/(jpeg|png|webp)$/.test(type))return reply({ok:false,error:'Unsupported image type'},415);
        const data=await request.arrayBuffer();if(!data.byteLength||data.byteLength>12582912)return reply({ok:false,error:'Photo must be under 12 MB'},413);
        const used=(await env.DB.prepare("SELECT count(*) AS n FROM camera_photos WHERE code_hash=? AND status!='rejected'").bind(hash).first()).n;
        if(!guest.camera_exposures||used>=guest.camera_exposures)return reply({ok:false,error:'No exposures remain'},409);
        const id=crypto.randomUUID(),key=hash+'/'+id;
        try{await env.DB.prepare("INSERT INTO camera_photos(id,code_hash,object_key,content_type,byte_size,created_at,status) VALUES(?,?,?,?,?,?,'approved')").bind(id,hash,key,type,data.byteLength,Date.now()).run();}
        catch(error){await env.PHOTOS.delete(key);if(String(error).includes('exposure quota exhausted'))return reply({ok:false,error:'No exposures remain'},409);throw error;}
        try{await env.PHOTOS.put(key,data,{httpMetadata:{contentType:type}});}
        catch(error){await env.DB.prepare('DELETE FROM camera_photos WHERE id=?').bind(id).run();throw error;}
        return reply({ok:true,id,used:used+1,remaining:guest.camera_exposures-used-1});
      }
      if(path.startsWith('/camera/photo/')&&request.method==='GET'){
        const id=path.slice('/camera/photo/'.length),code=new URL(request.url).searchParams.get('code')||'';
        if(!/^[a-f0-9-]{36}$/.test(id))return reply({ok:false,error:'Not found'},404);
        const admin=await adminAuthorized(request,env);
        if(!admin&&!/^[a-zA-Z0-9]{8,64}$/.test(code))return reply({ok:false,error:'Not found'},404);
        const hash=await sha256(code);
        if(!admin){
          const guest=await env.DB.prepare('SELECT g.revoked,s.synced_at FROM guests g JOIN sync_state s ON s.id=1 WHERE g.code_hash=?').bind(hash).first();
          if(!guest||guest.revoked)return reply({ok:false,error:'Invalid invitation'},403);
          if(Date.now()-guest.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000)return reply({ok:false,error:'Invitation data unavailable'},503);
        }
        const schedule=await cameraSchedule(env);
        const revealed=await albumRevealed(env,schedule);
        // Admin sees anything; after the reveal any verified guest sees every
        // photo that was not rejected (moderation deletes rejected objects);
        // before the reveal only the uploader sees their own.
        const scope=admin?'1=1':revealed?"status!='rejected'":"code_hash=? AND status!='rejected'";
        const photo=await env.DB.prepare(`SELECT object_key,content_type FROM camera_photos WHERE id=? AND (${scope})`).bind(...(admin||revealed?[id]:[id,hash])).first();
        if(!photo)return reply({ok:false,error:'Not found'},404);
        const object=await env.PHOTOS.get(photo.object_key);if(!object)return reply({ok:false,error:'Not found'},404);
        return new Response(object.body,{headers:{...headers,'Content-Type':photo.content_type,'Cache-Control':'private, no-store'}});
      }
      // Public camera routes for open-guest invitations (/dear-beloved-guest) and
      // the standalone open upload/album page (/upload-photograph?open=1). Each
      // browser/phone receives a signed device token stored in IndexedDB and a
      // server-enforced per-device photo roll (default 12), plus a global cap.
      // Uploads land in the exact same D1 table and R2 bucket under
      // ALBUM_ADMIN_OWNER with `public/<deviceHash>/<id>` keys so they work
      // without a D1 schema migration and appear in /album-admin and the album.
      if(path==='/camera/public/state'&&request.method==='GET'){
        const url=new URL(request.url);
        const openAll=url.searchParams.get('open')==='1';
        const device=await verifyPublicDevice(url.searchParams.get('device')||request.headers.get('X-Camera-Device'),env)
          ||await mintPublicDevice(env);
        const schedule=await cameraSchedule(env);
        const scheduleRevealed=await albumRevealed(env,schedule);
        const unlocked=openAll||Date.now()>=schedule.openAt;
        const closed=openAll?false:cameraClosed(schedule);
        const revealed=openAll||scheduleRevealed;
        const limit=publicCameraLimit(env);
        const globalLimit=publicCameraGlobalLimit(env);
        const used=(await env.DB.prepare("SELECT count(*) AS n FROM camera_photos WHERE code_hash=? AND object_key LIKE ? AND status!='rejected'").bind(ALBUM_ADMIN_OWNER,device.prefix+'%').first())?.n||0;
        const totalUploaded=(await env.DB.prepare("SELECT count(*) AS n FROM camera_photos WHERE status!='rejected'").first())?.n||0;
        const photos=revealed
          ?(await env.DB.prepare("SELECT id,created_at AS createdAt,status FROM camera_photos WHERE status!='rejected' ORDER BY created_at DESC").all()).results||[]
          :(await env.DB.prepare("SELECT id,created_at AS createdAt,status FROM camera_photos WHERE code_hash=? AND object_key LIKE ? AND status!='rejected' ORDER BY created_at DESC").bind(ALBUM_ADMIN_OWNER,device.prefix+'%').all()).results||[];
        return reply({ok:true,public:true,openAll,deviceToken:device.token,confirmed:true,exposures:limit,used,totalUploaded,globalLimit,revealed,unlocked,closed:closed||totalUploaded>=globalLimit,unlockAt:new Date(schedule.openAt).toISOString(),revealAt:new Date(schedule.revealAt).toISOString(),closeAt:new Date(schedule.closeAt).toISOString(),photos});
      }
      if(path==='/camera/public/upload'&&request.method==='POST'){
        const url=new URL(request.url);
        const openAll=url.searchParams.get('open')==='1';
        const device=await verifyPublicDevice(request.headers.get('X-Camera-Device')||url.searchParams.get('device'),env);
        if(!device)return reply({ok:false,error:'Reload the page to start your camera roll'},400);
        const schedule=await cameraSchedule(env);
        if(!openAll){
          if(Date.now()<schedule.openAt)return reply({ok:false,error:'The wedding camera opens 30 minutes before the celebration'},423);
          if(cameraClosed(schedule))return reply({ok:false,error:'The wedding camera is closed'},409);
        }
        const limit=publicCameraLimit(env);
        const globalLimit=publicCameraGlobalLimit(env);
        const totalUploaded=(await env.DB.prepare("SELECT count(*) AS n FROM camera_photos WHERE status!='rejected'").first())?.n||0;
        if(totalUploaded>=globalLimit)return reply({ok:false,error:'The wedding album has reached its photo limit'},409);
        const used=(await env.DB.prepare("SELECT count(*) AS n FROM camera_photos WHERE code_hash=? AND object_key LIKE ? AND status!='rejected'").bind(ALBUM_ADMIN_OWNER,device.prefix+'%').first())?.n||0;
        if(used>=limit)return reply({ok:false,error:'No exposures remain'},409);
        const type=(request.headers.get('Content-Type')||'').split(';')[0].trim();
        if(!/^image\/(jpeg|png|webp)$/.test(type))return reply({ok:false,error:'Unsupported image type'},415);
        const data=await request.arrayBuffer();
        if(!data.byteLength||data.byteLength>12582912)return reply({ok:false,error:'Photo must be under 12 MB'},413);
        const id=crypto.randomUUID(),key=device.prefix+id;
        try{await env.PHOTOS.put(key,data,{httpMetadata:{contentType:type}});}
        catch{return reply({ok:false,error:'Could not store the photo'},503);}
        try{
          await env.DB.prepare("INSERT INTO camera_photos(id,code_hash,object_key,content_type,byte_size,created_at,status) VALUES(?,?,?,?,?,?,'approved')").bind(id,ALBUM_ADMIN_OWNER,key,type,data.byteLength,Date.now()).run();
        }catch(error){
          await env.PHOTOS.delete(key);
          if(String(error).includes('exposure quota exhausted'))return reply({ok:false,error:'Run the updated schema.sql before using album uploads'},503);
          throw error;
        }
        return reply({ok:true,id,used:used+1,remaining:Math.max(0,limit-used-1)});
      }
      if(path.startsWith('/camera/public/photo/')&&request.method==='GET'){
        const id=path.slice('/camera/public/photo/'.length);
        if(!/^[a-f0-9-]{36}$/.test(id))return reply({ok:false,error:'Not found'},404);
        const url=new URL(request.url);
        const openAll=url.searchParams.get('open')==='1';
        const photo=await env.DB.prepare("SELECT object_key,content_type FROM camera_photos WHERE id=? AND status!='rejected'").bind(id).first();
        if(!photo)return reply({ok:false,error:'Not found'},404);
        if(!openAll){
          const schedule=await cameraSchedule(env);
          const revealed=await albumRevealed(env,schedule);
          if(!revealed){
            const device=await verifyPublicDevice(url.searchParams.get('device')||request.headers.get('X-Camera-Device'),env);
            if(!device||!String(photo.object_key||'').startsWith(device.prefix))return reply({ok:false,error:'Not found'},404);
          }
        }
        const object=await env.PHOTOS.get(photo.object_key);if(!object)return reply({ok:false,error:'Not found'},404);
        return new Response(object.body,{headers:{...headers,'Content-Type':photo.content_type,'Cache-Control':'private, no-store'}});
      }
      // Non-private gift transfer details and public wishes feed for open guest
      // invitations (/dear-beloved-guest) that have no personal RSVP code.
      if(path==='/public-content'&&request.method==='GET'){
        const url=new URL(request.url);
        let gifts=[];
        try{
          const row=await env.DB.prepare('SELECT gifts FROM content WHERE id=1').first();
          if(row?.gifts){const parsed=JSON.parse(row.gifts);if(Array.isArray(parsed))gifts=parsed;}
        }catch{}
        const wishesOwner=await wishesSource(env);
        let wishesData={wishes:[],total:0,hasMore:false};
        if(wishesOwner==='edge'){
          try{
            const limit=wishPageSize(url.searchParams.get('limit'));
            const offset=Math.max(Math.floor(Number(url.searchParams.get('offset'))||0),0);
            wishesData=await readWishesPage(env,limit,offset);
          }catch{}
        }
        return reply({ok:true,gifts,wishesSource:wishesOwner,...wishesData});
      }
      if(path==='/sync' && request.method==='POST') {
        if(!await authorized(request,env.SYNC_SECRET)) return reply({ok:false,error:'Unauthorized'},401);
        const text=await request.text();
        if(text.length>2000000) return reply({ok:false,error:'Snapshot too large'},413);
        let body,data;
        try {body=JSON.parse(text);data=validateSnapshot(body);}catch{return reply({ok:false,error:'Invalid snapshot'},400);}
        const rows=data.guests;
        const previous=await env.DB.prepare('SELECT source_version FROM sync_state WHERE id=1').first();
        if(previous && body.version<previous.source_version) return reply({ok:false,error:'Stale snapshot'},409);
        // The sheet pushes a snapshot every couple of minutes whether or not
        // anything changed. D1 bills per row written and per row read, so an
        // unchanged push used to cost ~225 writes and ~330 reads for 111 guests.
        // Each part of the snapshot now carries a digest: a part that matches the
        // digest of the last applied push is not touched at all, and a part that
        // does change writes only the rows that differ.
        const condition='NOT EXISTS (SELECT 1 FROM sync_state WHERE id=1 AND source_version>?)';
        const guestPayload=JSON.stringify(rows);
        const contentDigest=await sha256(data.gifts+'\n'+data.wishlist);
        const cameraDigest=data.camera?await sha256(JSON.stringify([data.camera.openAt,data.camera.revealAt,data.camera.closeAt])):'';
        const source=await wishlistSource(env);
        // A database that has not run the newest schema has no digest table, so
        // the digest is simply not used and nothing fails.
        let digest=null,digestReady=true;
        try {digest=await env.DB.prepare('SELECT guests,content,camera,mode FROM sync_digest WHERE id=1').first();}
        catch {digestReady=false;}
        // Wishes have their own digest table and owner. The digest table and the
        // wishes tables arrive together, so a missing digest also means "this
        // database predates the guestbook" and the mirror is skipped entirely.
        const wishesOwner=await wishesSource(env);
        const wishesPayload=data.wishesSent?JSON.stringify(data.wishes):'';
        const wishesDigestHash=data.wishesSent?await sha256(wishesPayload):'';
        let wishDigest=null,wishDigestReady=data.wishesSent;
        if(data.wishesSent) {
          try {wishDigest=await env.DB.prepare('SELECT wishes,mode FROM wishes_digest WHERE id=1').first();}
          catch {wishDigestReady=false;}
        }
        // The guest list mirrors only while the sheet owns it. Once the dashboard
        // has taken it over, the sheet's Guests and RSVP tabs are history and the
        // next push must not put them back.
        const guestsOwner=await guestsSource(env);
        const rsvpPayload=data.rsvpSent?JSON.stringify(data.rsvp):'';
        // The RSVP answers ride in the guest digest: they are part of the same
        // tab-driven copy, and a new answer is a reason to refresh both.
        const guestsDigest=await sha256(guestPayload+'\n'+rsvpPayload);
        const sameGuests=digestReady&&Boolean(digest)&&digest.guests===guestsDigest;
        const sameContent=digestReady&&Boolean(digest)&&digest.content===contentDigest;
        const sameCamera=digestReady&&Boolean(digest)&&digest.camera===cameraDigest;
        let applyGuests=!sameGuests;
        let guestListKept=false;
        if(applyGuests&&rows.length===0) {
          // An empty payload is what a deleted or half-restored Guests tab looks
          // like. Keeping the current whitelist beats trusting it.
          const held=Number((await env.DB.prepare('SELECT count(*) AS n FROM guests').first())?.n)||0;
          if(held>0){ applyGuests=false; guestListKept=true; }
        }
        if(applyGuests&&guestsOwner!=='sheet') applyGuests=false;
        const applyContent=!sameContent;
        const applyCamera=Boolean(data.camera)&&!sameCamera;
        // The wishlist mirror only has to run when the tab changed, or once
        // after the list changed hands (a takeover or a hand-back clears `mode`).
        const mirrorNeeded=applyContent||(digest?.mode||'')!==source;
        const applyDigest=digestReady&&(applyGuests||applyContent||applyCamera||(digest?.mode||'')!==source);
        const statements=[];
        if(applyGuests) {
          statements.push(...mirrorGuestStatements(env,rows,data.rsvpSent?data.rsvp:null,body.version));
        }
        if(applyContent) {
          statements.push(env.DB.prepare(`INSERT INTO content(id,gifts,wishlist) VALUES(1,?,?)
            ON CONFLICT(id) DO UPDATE SET gifts=excluded.gifts,wishlist=excluded.wishlist
            WHERE ${condition} AND (content.gifts<>excluded.gifts OR content.wishlist<>excluded.wishlist)`)
            .bind(data.gifts,data.wishlist,body.version));
        }
        if(applyCamera) {
          statements.push(
            env.DB.prepare(`INSERT INTO camera_schedule(id,camera_open_at,album_reveal_at) SELECT 1,?,?
              WHERE NOT EXISTS(SELECT 1 FROM camera_schedule WHERE id=1) AND ${condition}`).bind(data.camera.openAt,data.camera.revealAt,body.version),
            env.DB.prepare(`UPDATE camera_schedule SET camera_open_at=?,album_reveal_at=?
              WHERE id=1 AND (camera_open_at<>? OR album_reveal_at<>?) AND ${condition}`)
              .bind(data.camera.openAt,data.camera.revealAt,data.camera.openAt,data.camera.revealAt,body.version),
            env.DB.prepare(`INSERT INTO camera_close(id,camera_close_at) SELECT 1,?
              WHERE NOT EXISTS(SELECT 1 FROM camera_close WHERE id=1) AND ${condition}`).bind(data.camera.closeAt,body.version),
            env.DB.prepare(`UPDATE camera_close SET camera_close_at=?
              WHERE id=1 AND camera_close_at<>? AND ${condition}`).bind(data.camera.closeAt,data.camera.closeAt,body.version));
        }
        if(applyDigest) {
          statements.push(env.DB.prepare(`INSERT INTO sync_digest(id,guests,content,camera,mode) VALUES(1,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET guests=excluded.guests,content=excluded.content,camera=excluded.camera,mode=excluded.mode`)
            .bind(applyGuests?guestsDigest:(digest?.guests||''),
              applyContent?contentDigest:(digest?.content||''),
              applyCamera?cameraDigest:(digest?.camera||''),
              source));
        }
        // The guestbook mirrors only while the sheet owns it, and only when the
        // Wishes tab changed or the owner just changed hands. A spreadsheet that
        // predates this part sends no `wishes`, which must never read as "the
        // couple deleted every wish".
        const sameWishes=wishDigestReady&&Boolean(wishDigest)&&wishDigest.wishes===wishesDigestHash;
        const mirrorWishes=wishDigestReady&&data.wishesSent&&wishesOwner==='sheet'
          &&(!sameWishes||(wishDigest?.mode||'')!==wishesOwner);
        if(mirrorWishes) statements.push(...mirrorWishesStatements(env,data.wishes,body.version));
        if(wishDigestReady&&data.wishesSent&&(mirrorWishes||!wishDigest||(wishDigest?.mode||'')!==wishesOwner)) {
          statements.push(env.DB.prepare(`INSERT INTO wishes_digest(id,wishes,mode) VALUES(1,?,?)
            ON CONFLICT(id) DO UPDATE SET wishes=excluded.wishes,mode=excluded.mode`).bind(wishesDigestHash,wishesOwner));
        }
        statements.push(env.DB.prepare('INSERT INTO sync_state(id,synced_at,source_version) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET synced_at=excluded.synced_at,source_version=excluded.source_version WHERE excluded.source_version>=sync_state.source_version').bind(Date.now(),body.version));
        await env.DB.batch(statements);
        // Only a push that actually applied something logs, so `wrangler tail`
        // shows the real changes and not one line every five minutes.
        if(applyGuests||applyContent||applyCamera||mirrorWishes) {
          console.log(JSON.stringify({sync:{version:body.version,count:rows.length,guests:applyGuests,guestList:guestsOwner,guestsKept:guestListKept,content:applyContent,camera:applyCamera,wishlist:source,wishes:wishesOwner,statements:statements.length}}));
        }
        // While the sheet owns the wishlist, every sync refreshes the copy here.
        // Claims still go to Apps Script, so this stays a mirror; the copy is
        // what makes the takeover a single click with nothing to import. This
        // runs even when the snapshot digest matches, because handing the list
        // back must restore the sheet's rows over whatever the dashboard has.
        const wishlist=source==='edge';
        let dropped=0;
        if(!wishlist&&mirrorNeeded&&await wishlistReady(env)) {
          const mirror=await env.DB.batch(mirrorWishlistStatements(env,data.wishlistItems,body.version));
          dropped=Number(mirror?.[0]?.meta?.changes)||0;
        }
        // Pictures only orphan when a gift row actually went away; scanning for
        // them on every push was 28 row reads per sync for nothing.
        if(dropped) await pruneWishlistImages(env);
        return reply({ok:true,count:rows.length,wishlist:wishlist?'edge':'sheet',wishes:wishesOwner,guests:guestsOwner,guestsKept:guestListKept,applied:{guests:applyGuests,content:applyContent,camera:applyCamera,statements:statements.length}});
      }
      if(path==='/validate' && request.method==='POST') {
        const text=await request.text();
        if(text.length>4096) return reply({ok:false,error:'Invalid invitation'},400);
        let code;
        try{code=JSON.parse(text).code;}catch{return reply({ok:false,error:'Invalid invitation'},400);}
        if(typeof code!=='string'||!/^[a-zA-Z0-9]{8,64}$/.test(code)) return reply({ok:false,error:'Invalid invitation'},400);
        const hash=await sha256(code);
        // One indexed query returns readiness and the matching guest only.
        const row=await env.DB.prepare('SELECT s.synced_at,g.name,g.max_guests,g.revoked FROM sync_state s LEFT JOIN guests g ON g.code_hash=? WHERE s.id=1').bind(hash).first();
        if(!row || Date.now()-row.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000) return reply({ok:false,unavailable:true},503);
        if(!row.name || row.revoked) return reply({ok:false,error:'Invalid invitation'},403);
        return reply({ok:true,guest:{name:row.name,maxGuests:row.max_guests}});
      }
      // One edge call for everything a verified guest needs to see: their name,
      // the gift methods and the wishlist. Saved RSVP answers and wishes stay
      // in the spreadsheet and still load from Apps Script. Answers 503 if the
      // mirror is stale, so the page falls back to the sheet instead of
      // showing half a page.
      if(path==='/invite' && request.method==='GET') {
        const code=new URL(request.url).searchParams.get('code');
        if(typeof code!=='string'||!/^[a-zA-Z0-9]{8,64}$/.test(code)) return reply({ok:false,error:'Invalid invitation'},400);
        const payload=await invitePayload(env,code);
        if(payload.unavailable) return reply({ok:false,unavailable:true},503);
        if(payload.invalid) return reply({ok:false,error:'Invalid invitation'},403);
        return reply({ok:true,...payload});
      }
      // The guest list in the dashboard. While the sheet owns it this is the
      // mirror; the takeover makes it the list, and the RSVP comes with it
      // because an answer needs a guest the database knows.
      if(path==='/guests/admin' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await guestListReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const url=new URL(request.url);
        const limit=Math.min(Math.max(Number(url.searchParams.get('limit'))||50,1),100);
        const offset=Math.max(Number(url.searchParams.get('offset'))||0,0);
        const list=await readGuestList(env,{offset,limit,search:url.searchParams.get('search')||'',status:url.searchParams.get('status')||''});
        return reply({ok:true,source:await guestsSource(env),total:list.total,guests:list.guests,summary:await readGuestSummary(env)});
      }
      if(path==='/guests/admin/save' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await guestListReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        if((await guestsSource(env))!=='edge') return reply({ok:false,error:'Take the guest list over before editing it here'},409);
        const body=await request.json().catch(()=>null);
        const name=guestName(body?.name);
        if(!name) return reply({ok:false,error:'A guest needs a name'},400);
        const maxGuests=smallCount(body?.maxGuests,2);
        if(maxGuests<1) return reply({ok:false,error:'Allow at least one seat'},400);
        const existing=/^[a-f0-9]{64}$/.test(String(body?.codeHash||''))?String(body.codeHash):'';
        let hash=existing,code='';
        if(!hash) {
          // A new invitation: a code is generated unless the couple typed one,
          // and it is permanent afterwards, because the RSVP and the guest's
          // photos hang off the hash of it.
          code=guestCode(body?.code)||newGuestCode();
          hash=await sha256(code);
          const clash=await env.DB.prepare('SELECT 1 FROM guests WHERE code_hash=?').bind(hash).first();
          if(clash) return reply({ok:false,error:'That code already belongs to a guest'},409);
        } else {
          const current=await env.DB.prepare('SELECT code FROM guest_details WHERE code_hash=?').bind(hash).first();
          code=current?.code||'';
        }
        const now=Date.now();
        const revoked=body?.revoked===true?1:0;
        // The camera quota follows the invitation size and the answer already on
        // file, so shrinking a party does not leave a quota it never had.
        const answer=await env.DB.prepare('SELECT attendance,guests FROM rsvp_responses WHERE code_hash=?').bind(hash).first();
        const exposures=answer?.attendance==='attending'?Math.min(answer.guests,maxGuests)*EXPOSURES_PER_GUEST:0;
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO guests(code_hash,name,max_guests,camera_exposures,revoked) VALUES(?,?,?,?,?)
            ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,max_guests=excluded.max_guests,
              camera_exposures=excluded.camera_exposures,revoked=excluded.revoked`)
            .bind(hash,name,maxGuests,exposures,revoked),
          env.DB.prepare(`INSERT INTO guest_details(code_hash,code,category,lang,likely_not,definitely_not,shared,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?)
            ON CONFLICT(code_hash) DO UPDATE SET code=excluded.code,category=excluded.category,lang=excluded.lang,
              likely_not=excluded.likely_not,definitely_not=excluded.definitely_not,
              shared=excluded.shared,updated_at=excluded.updated_at`)
            .bind(hash,code,guestCategory(body?.category),guestLanguage(body?.lang),
              smallCount(body?.likelyNot),smallCount(body?.definitelyNot),
              body?.shared===true?1:0,now,now)
        ]);
        return reply({ok:true,codeHash:hash,code,created:!existing});
      }
      if(path==='/guests/admin/remove' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if((await guestsSource(env))!=='edge') return reply({ok:false,error:'Take the guest list over before editing it here'},409);
        const body=await request.json().catch(()=>null);
        const hash=String(body?.codeHash||'');
        if(!/^[a-f0-9]{64}$/.test(hash)) return reply({ok:false,error:'Invalid guest'},400);
        // Photos already in the album keep their copy: they are the couple's
        // memories and the album shows them by name, not by invitation.
        await env.DB.batch([
          env.DB.prepare('DELETE FROM guests WHERE code_hash=?').bind(hash),
          env.DB.prepare('DELETE FROM guest_details WHERE code_hash=?').bind(hash),
          env.DB.prepare('DELETE FROM rsvp_responses WHERE code_hash=?').bind(hash)
        ]);
        return reply({ok:true});
      }
      // One click, reversible, like the wishlist and the guestbook. A takeover
      // refuses an empty copy, and one without codes would leave the couple
      // unable to send a link until the next sheet push.
      if(path==='/guests/admin/source' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await guestListReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const body=await request.json().catch(()=>null);
        const source=body?.source==='edge'?'edge':'sheet';
        if(source==='edge') {
          const guests=Number((await env.DB.prepare('SELECT count(*) AS n FROM guests').first())?.n)||0;
          const codes=Number((await env.DB.prepare("SELECT count(*) AS n FROM guest_details WHERE code<>''").first())?.n)||0;
          if(!guests) return reply({ok:false,error:'The local guest list is empty; let one sheet sync run first'},409);
          if(codes<guests) return reply({ok:false,error:'The invitation codes are still arriving; let one sheet sync run first'},409);
        }
        await env.DB.prepare('INSERT INTO guests_config(id,source) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source').bind(source).run();
        // A hand-back has to put the sheet's rows back over the dashboard's
        // edits, so the next sync must re-read them instead of trusting the digest.
        try {await env.DB.prepare("UPDATE sync_digest SET guests='' WHERE id=1").run();} catch {}
        return reply({ok:true,source});
      }
      // Words of Love, once the edge owns it: the feed is public to verified
      // guests and a wish is one upsert keyed by the guest's code hash.
      if(path==='/wishes' && request.method==='GET') {
        const url=new URL(request.url);
        const code=url.searchParams.get('code')||'';
        if(!/^[a-zA-Z0-9]{8,64}$/.test(code)) return reply({ok:false,error:'Invalid invitation'},400);
        const guest=await guestByCode(env,code);
        if(guest.stale) return reply({ok:false,unavailable:true},503);
        if(guest.invalid) return reply({ok:false,error:'Invalid invitation'},403);
        if((await wishesSource(env))!=='edge') return reply({ok:false,error:'The wishes still live in the sheet'},409);
        const limit=wishPageSize(url.searchParams.get('limit'));
        const offset=Math.max(Math.floor(Number(url.searchParams.get('offset'))||0),0);
        return reply({ok:true,...await readWishesPage(env,limit,offset),source:'edge'});
      }
      if(path==='/wishes' && request.method==='POST') {
        const body=await request.json().catch(()=>null);
        const code=typeof body?.code==='string'?body.code:'';
        if(!/^[a-zA-Z0-9]{8,64}$/.test(code)) return reply({ok:false,error:'Invalid invitation'},400);
        const message=safeWishMessage(body?.message);
        if(!message) return reply({ok:false,error:'A wish needs a few words'},400);
        const guest=await guestByCode(env,code);
        if(guest.stale) return reply({ok:false,unavailable:true},503);
        if(guest.invalid) return reply({ok:false,error:'Invalid invitation'},403);
        if((await wishesSource(env))!=='edge') return reply({ok:false,error:'The wishes still live in the sheet'},409);
        const now=Date.now();
        // Editing keeps the first submission time and the moderation flag, the
        // same way the sheet's saveWish_ preserved its Hide column.
        await env.DB.prepare(`INSERT INTO wishes(code_hash,name,message,submitted_at,updated_at,hidden) VALUES(?,?,?,?,?,0)
          ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,message=excluded.message,updated_at=excluded.updated_at`)
          .bind(guest.hash,guest.name,message,now,now).run();
        const row=await env.DB.prepare('SELECT name,message,submitted_at FROM wishes WHERE code_hash=?').bind(guest.hash).first();
        // The reply carries the first page so the page can render its feed
        // without a second request, and the total so it knows to offer more.
        return reply({ok:true,wish:{name:row.name,message:row.message,submittedAt:new Date(row.submitted_at).toISOString()},
          ...await readWishesPage(env,wishPageSize(body?.limit),0),source:'edge'});
      }
      // Claims at the edge: one conditional UPDATE instead of a POST to Apps
      // Script plus a forced re-sync, which is what made claiming feel slow.
      // Releasing works the same way, and a repeat of the same request is
      // idempotent so a retried click cannot double-claim or fail.
      if(path==='/wishlist/claim' && request.method==='POST') {
        const body=await request.json().catch(()=>null);
        const code=request.headers.get('X-Invitation-Code')||body?.code||'';
        if(typeof code!=='string'||!/^[a-zA-Z0-9]{8,64}$/.test(code)) return reply({ok:false,error:'Invalid invitation'},400);
        if((await wishlistSource(env))!=='edge') return reply({ok:false,error:'The wishlist still lives in the sheet'},409);
        const id=String(body?.id||'').trim().toLowerCase();
        if(!/^[a-z0-9_-]{1,64}$/.test(id)) return reply({ok:false,error:'Invalid gift'},400);
        const claimId=String(body?.requestId||'');
        if(!/^[a-zA-Z0-9-]{16,80}$/.test(claimId)) return reply({ok:false,error:'Invalid claim request'},400);
        const hash=await sha256(code);
        const guest=await env.DB.prepare('SELECT g.revoked,s.synced_at FROM guests g JOIN sync_state s ON s.id=1 WHERE g.code_hash=?').bind(hash).first();
        if(!guest||guest.revoked) return reply({ok:false,error:'Invalid invitation'},403);
        if(Date.now()-guest.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000) return reply({ok:false,error:'Invitation data unavailable'},503);
        const result=await changeWishlistClaim(env,hash,id,body?.release===true,claimId);
        if(!result.ok&&result.reason==='missing') return reply({ok:false,error:'Gift not found'},404);
        if(!result.ok) return reply({ok:false,error:'This gift was claimed on another invitation',byOther:true},409);
        return reply({ok:true,id:result.id,name:result.name,claimed:result.claimed});
      }
      // The dashboard owns the list once the edge takes it over: add, edit,
      // hide, reorder and release someone else's claim.
      if(path==='/wishlist/admin' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const rows=await env.DB.prepare(`SELECT w.id,w.name,w.description,w.image,w.link,w.price,w.hidden,w.sort,
            w.claimed_at AS claimedAt,w.claimed_by_hash AS claimedByHash,g.name AS claimedBy,
            i.display_key AS displayKey,i.byte_size AS imageBytes,i.updated_at AS imageUpdatedAt,
            i.source_url AS imageSource
          FROM wishlist_items w LEFT JOIN guests g ON g.code_hash=w.claimed_by_hash
          LEFT JOIN wishlist_images i ON i.item_id=w.id
          ORDER BY w.sort, w.name`).all();
        return reply({ok:true,source:await wishlistSource(env),items:(rows.results||[]).map(item=>({
          id:item.id,name:item.name,description:item.description,image:item.image,link:item.link,price:item.price,
          hidden:Boolean(item.hidden),sort:item.sort,
          // A copy counts only while it matches the current link, so a URL the
          // sheet changed behind the dashboard's back shows as needing a re-copy.
          hasImage:Boolean(item.displayKey)&&(item.imageSource||'')===(item.image||''),
          imagePath:item.displayKey?`/wishlist/image/${encodeURIComponent(item.id)}?v=${item.imageUpdatedAt||0}`:'',
          imageBytes:item.imageBytes||0,imageUpdatedAt:item.imageUpdatedAt||null,
          imageSource:item.imageSource||'',
          claimed:Boolean(item.claimedByHash),claimedBy:item.claimedBy||'',claimedAt:item.claimedAt||null
        }))});
      }
      if(path==='/wishlist/admin/save' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        if((await wishlistSource(env))!=='edge') return reply({ok:false,error:'Take the wishlist over before editing it here'},409);
        const body=await request.json().catch(()=>null);
        const name=String(body?.name||'').trim().slice(0,100);
        if(!body||!name) return reply({ok:false,error:'A gift needs a name'},400);
        const id=body.id?wishlistId(body.id):wishlistId(name);
        if(!id) return reply({ok:false,error:'A gift needs an id'},400);
        const now=Date.now();
        const sort=Number.isInteger(body.sort)?body.sort:now;
        const image=safeImageUrl(body.image);
        // A stored copy belongs to the URL it was made from. Saving a different
        // link (or clearing it) drops the old copy, so the guest page never
        // shows the previous gift's photo; the dashboard then copies the new one.
        let previous=null;
        try {previous=await env.DB.prepare('SELECT i.display_key AS displayKey,w.image AS image FROM wishlist_items w LEFT JOIN wishlist_images i ON i.item_id=w.id WHERE w.id=?').bind(id).first();} catch {}
        await env.DB.prepare(`INSERT INTO wishlist_items(id,name,description,image,link,price,hidden,sort,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,image=excluded.image,link=excluded.link,
            price=excluded.price,hidden=excluded.hidden,sort=excluded.sort,updated_at=excluded.updated_at`)
          .bind(id,name,String(body.description||'').trim().slice(0,500),image,safeLinkUrl(body.link),
            String(body.price||'').trim().slice(0,40),body.hidden===true?1:0,sort,now,now).run();
        if(previous&&previous.displayKey&&(previous.image||'')!==image) {
          try {await env.DB.prepare('DELETE FROM wishlist_images WHERE item_id=?').bind(id).run();} catch {}
          try {await env.PHOTOS.delete(previous.displayKey);} catch {}
        }
        return reply({ok:true,id,hasImage:Boolean(previous?.displayKey)&&(previous.image||'')===image});
      }
      if(path==='/wishlist/admin/remove' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if((await wishlistSource(env))!=='edge') return reply({ok:false,error:'Take the wishlist over before editing it here'},409);
        const body=await request.json().catch(()=>null);
        if(!body||!/^[a-z0-9_-]{1,64}$/.test(String(body.id||''))) return reply({ok:false,error:'Invalid gift'},400);
        const id=String(body.id);
        // Drop our stored copy with the row, or the bucket keeps paying for a
        // picture nobody can reach any more.
        let copy=null;
        try {copy=await env.DB.prepare('SELECT display_key FROM wishlist_images WHERE item_id=?').bind(id).first();} catch {}
        await env.DB.prepare('DELETE FROM wishlist_items WHERE id=?').bind(id).run();
        if(copy) {
          try {await env.DB.prepare('DELETE FROM wishlist_images WHERE item_id=?').bind(id).run();} catch {}
          if(copy.display_key) {try {await env.PHOTOS.delete(copy.display_key);} catch {}}
        }
        return reply({ok:true});
      }
      if(path==='/wishlist/admin/release' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if((await wishlistSource(env))!=='edge') return reply({ok:false,error:'Take the wishlist over before editing it here'},409);
        const body=await request.json().catch(()=>null);
        if(!body||!/^[a-z0-9_-]{1,64}$/.test(String(body.id||''))) return reply({ok:false,error:'Invalid gift'},400);
        await env.DB.prepare("UPDATE wishlist_items SET claimed_by_hash='',claim_id='',claimed_at=NULL,updated_at=? WHERE id=?").bind(Date.now(),String(body.id)).run();
        return reply({ok:true});
      }
      // Taking the wishlist over is one click, and it is reversible: 'sheet'
      // hands control back and the next sync replaces the copy with the tab.
      // A takeover refuses an empty local list, because that would blank the
      // guest page until the couple rebuilt it by hand.
      if(path==='/wishlist/admin/source' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const body=await request.json().catch(()=>null);
        const source=body?.source==='edge'?'edge':'sheet';
        if(source==='edge') {
          const count=await env.DB.prepare('SELECT count(*) AS n FROM wishlist_items').first();
          if(!count?.n) return reply({ok:false,error:'The local wishlist is empty; let one sheet sync run first'},409);
        }
        await env.DB.prepare('INSERT INTO wishlist_config(id,source) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source').bind(source).run();
        // The next sync must re-check the list rather than trust the digest: a
        // hand-back has to put the sheet's rows back over the dashboard's edits,
        // and a takeover must stop mirroring even if the tab never changed.
        try {await env.DB.prepare("UPDATE sync_digest SET mode='' WHERE id=1").run();} catch {}
        return reply({ok:true,source});
      }
      // Words of Love in the dashboard: browse the whole guestbook, hide or
      // remove a message, and take it over from the sheet.
      if(path==='/wishes/admin' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const url=new URL(request.url);
        const limit=Math.min(Math.max(Number(url.searchParams.get('limit'))||50,1),100);
        const offset=Math.max(Number(url.searchParams.get('offset'))||0,0);
        let source,total,items;
        try {
          source=await wishesSource(env);
          total=Number((await env.DB.prepare('SELECT count(*) AS n FROM wishes').first())?.n)||0;
          const rows=await env.DB.prepare(`SELECT code_hash,name,message,submitted_at,hidden
            FROM wishes ORDER BY submitted_at DESC LIMIT ? OFFSET ?`).bind(limit,offset).all();
          items=(rows.results||[]).map(row=>({id:row.code_hash,name:row.name,message:row.message,
            submittedAt:new Date(row.submitted_at).toISOString(),hidden:Boolean(row.hidden)}));
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
        return reply({ok:true,source,total,items,limit,offset});
      }
      if(path==='/wishes/admin/moderate' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        const id=String(body?.id||'');
        if(!/^[a-f0-9]{64}$/.test(id)) return reply({ok:false,error:'Unknown wish'},400);
        if((await wishesSource(env))!=='edge') return reply({ok:false,error:'The wishes still live in the sheet'},409);
        const action=body?.action;
        if(action==='remove') await env.DB.prepare('DELETE FROM wishes WHERE code_hash=?').bind(id).run();
        else if(action==='hide'||action==='show') await env.DB.prepare('UPDATE wishes SET hidden=?,updated_at=? WHERE code_hash=?')
          .bind(action==='hide'?1:0,Date.now(),id).run();
        else return reply({ok:false,error:'Unknown action'},400);
        return reply({ok:true});
      }
      if(path==='/wishes/admin/source' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        const source=body?.source==='edge'?'edge':'sheet';
        try {
          if(source==='edge') {
            const count=await env.DB.prepare('SELECT count(*) AS n FROM wishes').first();
            if(!count?.n) return reply({ok:false,error:'The local guestbook is empty; let one sheet sync run first'},409);
          }
          await env.DB.prepare('INSERT INTO wishes_config(id,source) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source').bind(source).run();
          // Hand-back has to put the sheet's rows back over dashboard edits, and
          // a takeover must stop mirroring even when the tab never changed.
          try {await env.DB.prepare("UPDATE wishes_digest SET mode='' WHERE id=1").run();} catch {}
          return reply({ok:true,source});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/wishlist/admin/reorder' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        if((await wishlistSource(env))!=='edge') return reply({ok:false,error:'Take the wishlist over before reordering it here'},409);
        const body=await request.json().catch(()=>null);
        // The dashboard sends the whole order it just dropped into place, so a
        // single statement can rewrite every position and no half-applied
        // order can be left behind by a second click.
        if(!body||!Array.isArray(body.order)||body.order.length>1000) return reply({ok:false,error:'Invalid order'},400);
        const order=body.order.map(id=>String(id||''));
        if(order.some(id=>!/^[a-z0-9_-]{1,64}$/.test(id))||new Set(order).size!==order.length) return reply({ok:false,error:'Invalid order'},400);
        const known=await env.DB.prepare('SELECT id FROM wishlist_items').all();
        const ids=new Set((known.results||[]).map(row=>row.id));
        if(order.length!==ids.size||order.some(id=>!ids.has(id))) return reply({ok:false,error:'The list changed; refresh and try again'},409);
        const now=Date.now();
        await env.DB.batch(order.map((id,index)=>env.DB.prepare('UPDATE wishlist_items SET sort=?,updated_at=? WHERE id=?').bind(index,now,id)));
        return reply({ok:true,count:order.length});
      }
      // Serves our own copy of a gift picture. These are catalogue photos the
      // shop already publishes, so the route is public: an <img> tag cannot send
      // an invitation header, and keeping the URL free of the guest's code lets
      // every phone share one cache entry. Album photos stay private.
      if(path.startsWith('/wishlist/image/') && request.method==='GET') {
        const id=decodeURIComponent(path.slice('/wishlist/image/'.length));
        if(!/^[a-z0-9_-]{1,64}$/.test(id)) return reply({ok:false,error:'Not found'},404);
        let row;
        try {row=await env.DB.prepare(`SELECT i.display_key,i.content_type,i.source_url AS sourceUrl,w.image
          FROM wishlist_images i JOIN wishlist_items w ON w.id=i.item_id WHERE i.item_id=?`).bind(id).first();}
        catch{return reply({ok:false,error:'Not found'},404);}
        if(!row||!row.display_key||(row.sourceUrl||'')!==(row.image||'')) return reply({ok:false,error:'Not found'},404);
        const object=await env.PHOTOS.get(row.display_key);
        if(!object) return reply({ok:false,error:'Not found'},404);
        // The key carries the upload time, so a replaced picture gets a new URL
        // and this one can be cached hard forever.
        return new Response(object.body,{headers:{
          'Content-Type':row.content_type||'image/webp',
          'Cache-Control':'public, max-age=31536000, immutable',
          'Access-Control-Allow-Origin':'*',
          'X-Content-Type-Options':'nosniff'
        }});
      }
      // Hands the original bytes back to the dashboard so it can resize them in
      // a canvas. The Worker still does the download, so a shop CDN that blocks
      // hotlinking or omits CORS cannot stop the couple from saving a copy.
      if(path==='/wishlist/admin/image-source' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const id=String(new URL(request.url).searchParams.get('id')||'');
        if(!/^[a-z0-9_-]{1,64}$/.test(id)) return reply({ok:false,error:'Invalid gift'},400);
        const item=await env.DB.prepare('SELECT id,image FROM wishlist_items WHERE id=?').bind(id).first();
        if(!item) return reply({ok:false,error:'Gift not found'},404);
        const url=safeImageUrl(item.image);
        if(!url) return reply({ok:false,error:'That gift has no plain HTTPS image link'},400);
        const upstream=await fetchWishlistImage(url);
        if(upstream.error) return reply({ok:false,error:upstream.error},upstream.status);
        return new Response(upstream.data,{headers:{
          'Content-Type':upstream.type,
          'Cache-Control':'no-store',
          'Access-Control-Allow-Origin':'*',
          'X-Content-Type-Options':'nosniff'
        }});
      }
      // Stores the picture the dashboard resized. The browser already has the
      // bytes, so the Worker never downloads a store page or guesses at an
      // image type; it just keeps the copy and points the guest page at it.
      if(path==='/wishlist/admin/image' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const id=String(new URL(request.url).searchParams.get('id')||'');
        if(!/^[a-z0-9_-]{1,64}$/.test(id)) return reply({ok:false,error:'Invalid gift'},400);
        const item=await env.DB.prepare('SELECT id FROM wishlist_items WHERE id=?').bind(id).first();
        if(!item) return reply({ok:false,error:'Gift not found'},404);
        const type=(request.headers.get('Content-Type')||'').split(';')[0].trim();
        if(!/^image\/(webp|jpeg|png)$/.test(type)) return reply({ok:false,error:'Unsupported image type'},415);
        const data=await request.arrayBuffer();
        if(!data.byteLength||data.byteLength>4*1024*1024) return reply({ok:false,error:'Image must be under 4 MB'},413);
        const width=Math.max(0,Number(request.headers.get('X-Image-Width'))||0);
        const height=Math.max(0,Number(request.headers.get('X-Image-Height'))||0);
        const sourceUrl=safeImageUrl(request.headers.get('X-Image-Source')||'');
        const stored=await storeWishlistImage(env,id,sourceUrl,data,type,width,height);
        if(stored.error) return reply({ok:false,error:stored.error},stored.status);
        return reply({ok:true,id,imagePath:`/wishlist/image/${encodeURIComponent(id)}`,byteSize:stored.byteSize,width,height});
      }
      // Copies a pasted image URL without the dashboard's canvas, used when the
      // browser cannot decode the format. The bytes are kept as they arrived.
      if(path==='/wishlist/admin/fetch-image' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if(!await wishlistReady(env)) return reply({ok:false,error:'Run the updated schema.sql first'},503);
        const body=await request.json().catch(()=>null);
        const id=String(body?.id||'');
        if(!/^[a-z0-9_-]{1,64}$/.test(id)) return reply({ok:false,error:'Invalid gift'},400);
        const item=await env.DB.prepare('SELECT id,image FROM wishlist_items WHERE id=?').bind(id).first();
        if(!item) return reply({ok:false,error:'Gift not found'},404);
        const url=safeImageUrl(body?.url||item.image);
        if(!url) return reply({ok:false,error:'That address is not a plain HTTPS link'},400);
        const upstream=await fetchWishlistImage(url);
        if(upstream.error) return reply({ok:false,error:upstream.error},upstream.status);
        const stored=await storeWishlistImage(env,id,url,upstream.data,upstream.type);
        if(stored.error) return reply({ok:false,error:stored.error},stored.status);
        return reply({ok:true,id,imagePath:`/wishlist/image/${encodeURIComponent(id)}`,byteSize:stored.byteSize,width:0,height:0,source:url});
      }
      // Proxies read-only Apps Script queries (guest lookup, wishes feed,
      // receipt poll) server-side. The invitation page cannot call that
      // endpoint directly from a phone: Apps Script answers with a 302 to
      // script.googleusercontent.com and cannot set CORS headers, so the page
      // has to inject a <script> tag, which mobile browsers block. Forwarding
      // here removes that dependency. Writes still go straight to Apps Script,
      // so this route never sees a submitted RSVP. Nothing is cached or logged.
      // The invitation page's RSVP, once D1 owns the guest list. The name comes
      // from `guests`, never from the request, and the party size is checked
      // against the invitation the guest was actually given.
      if(path==='/rsvp' && request.method==='POST') {
        if((await guestsSource(env))!=='edge') return reply({ok:false,error:'The RSVP still lives in the sheet'},409);
        const body=await request.json().catch(()=>null);
        const code=typeof body?.code==='string'?body.code:'';
        if(!/^[a-zA-Z0-9]{8,64}$/.test(code)) return reply({ok:false,error:'Invalid invitation'},400);
        const requestId=String(body?.requestId||'');
        if(!/^[a-zA-Z0-9-]{8,80}$/.test(requestId)) return reply({ok:false,error:'Invalid RSVP request'},400);
        const attendance=body?.attendance==='attending'?'attending':body?.attendance==='not-attending'?'not-attending':'';
        if(!attendance) return reply({ok:false,error:'Choose an answer'},400);
        const hash=await sha256(code);
        const guest=await env.DB.prepare('SELECT name,max_guests,revoked FROM guests WHERE code_hash=?').bind(hash).first();
        if(!guest||guest.revoked) return reply({ok:false,error:'Invalid invitation'},403);
        let guests=0,events='';
        if(attendance==='attending') {
          const party=Number(body?.guests);
          if(!Number.isInteger(party)||party<1||party>guest.max_guests) return reply({ok:false,error:'Party size exceeds invitation allowance'},400);
          if(!EVENT_KEYS.has(body?.events)) return reply({ok:false,error:'Choose which events you can attend'},400);
          guests=party;
          events=body.events;
        }
        const result=await saveGuestRsvp(env,{hash,name:guest.name,attendance,guests,events,
          message:String(body?.message??'').slice(0,500),requestId,maxGuests:guest.max_guests});
        return reply(result);
      }
      if(path==='/rsvp' && request.method==='GET') {
        const incoming=new URL(request.url);
        // Once the guest list lives here, the page's guest lookup and receipt
        // checks are answered locally: the sheet no longer holds the RSVP, and
        // an invitation the sheet never learned about still has to work.
        if(await guestsSource(env)==='edge') {
          const action=incoming.searchParams.get('action')||'guest';
          const code=incoming.searchParams.get('code')||'';
          if(action==='guest'&&/^[a-zA-Z0-9]{8,64}$/.test(code)) {
            const payload=await invitePayload(env,code);
            if(payload.unavailable) return reply({ok:false,unavailable:true},503);
            if(payload.invalid) return reply({ok:false,error:'Invalid invitation'},403);
            return reply({ok:true,...payload});
          }
          if(action==='receipt') {
            const hash=await sha256(code);
            const row=await env.DB.prepare('SELECT request_id,attendance,guests,events,submitted_at FROM rsvp_responses WHERE code_hash=?').bind(hash).first().catch(()=>null);
            if(row&&row.request_id===String(incoming.searchParams.get('requestId')||'')) {
              return reply({ok:true,updated:false,submittedAt:new Date(row.submitted_at).toISOString(),recovered:true});
            }
            return reply({ok:false,pending:true});
          }
        }
        if(!env.RSVP_ENDPOINT) return reply({ok:false,error:'Not configured'},503);
        const target=new URL(env.RSVP_ENDPOINT);
        incoming.searchParams.forEach((value,key)=>{
          if(key!=='callback') target.searchParams.set(key,value);
        });
        const upstream=await fetch(target.href,{redirect:'follow',headers:{'Accept':'text/plain'}});
        const text=await upstream.text();
        if(text.length>200000) return reply({ok:false,error:'Upstream too large'},502);
        // Apps Script replies as a JSONP callback; strip it so the page
        // receives plain JSON it can parse.
        const match=text.match(/^\s*[A-Za-z_$][\w$]*\(([\s\S]*)\)\s*;?\s*$/);
        const jsonText=(match ? match[1] : text).trim();
        try {
          JSON.parse(jsonText);
        } catch {
          return reply({ok:false,error:'Upstream unavailable'},502);
        }
        return new Response(jsonText,{status:200,headers});
      }
      return reply({ok:false,error:'Not found'},404);
    }catch{return reply({ok:false,unavailable:true},503);}
  }
};
