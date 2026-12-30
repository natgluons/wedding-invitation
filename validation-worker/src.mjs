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
function safeGuestBookEvents(value) {
  return value==='holy-matrimony'||value==='reception' ? value : 'both';
}
function safeGuestBookLang(value) {
  return value==='id' ? 'id' : 'en';
}
function safeGuestBookPhone(value) {
  return String(value??'').trim().replace(/[^\d+\-\s()]/g,'').slice(0,32);
}
function safeGuestBookCode(value) {
  const code=String(value??'').trim();
  return /^[a-zA-Z0-9]{4,64}$/.test(code) ? code : '';
}
function safeGuestBookCount(value) {
  const n=Number.parseInt(String(value??''),10);
  return Number.isInteger(n)&&n>=1&&n<=100 ? n : 2;
}
function generateGuestCode() {
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes=new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let out='';
  for(const b of bytes) out+=alphabet[b%alphabet.length];
  return out;
}
async function pushGuestBookToSheet(env,action,guest) {
  const endpoint=String(env.RSVP_ENDPOINT||'').trim();
  const secret=String(env.SYNC_SECRET||'').trim();
  if(!endpoint||!secret) return {synced:false,reason:'unconfigured'};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12000);
  try {
    const response=await fetch(endpoint,{
      method:'POST',redirect:'follow',signal:controller.signal,
      headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({type:'guestbook',secret,action,guest})
    });
    const text=await response.text();
    let parsed=null;
    try{parsed=JSON.parse(text);}catch{}
    if(response.ok&&parsed&&parsed.ok===true) return {synced:true};
    return {synced:false,reason:(parsed&&parsed.error)||`HTTP ${response.status}`};
  } catch(error) {
    return {synced:false,reason:error?.name==='AbortError'?'timeout':'network'};
  } finally { clearTimeout(timer); }
}
function guestBookRow(row) {
  return {
    id:row.id,
    name:row.name,
    phone:row.phone||'',
    maxGuests:Number(row.max_guests)||2,
    events:safeGuestBookEvents(row.events),
    host:row.host||'',
    language:safeGuestBookLang(row.language),
    code:row.code||'',
    invited:Boolean(row.invited),
    invitedAt:row.invited_at?new Date(row.invited_at).toISOString():null,
    createdAt:row.created_at||0
  };
}
const RSVP_EVENT_LABELS={
  'both':'Holy Matrimony + Reception',
  'holy-matrimony':'Holy Matrimony only',
  'reception':'Reception only'
};
function rsvpEventKey(value) {
  const raw=String(value??'').trim();
  if(!raw) return '';
  const low=raw.toLowerCase();
  if(low==='both'||(low.includes('holy')&&low.includes('reception'))) return 'both';
  if(low==='holy-matrimony'||low.includes('holy')) return 'holy-matrimony';
  if(low==='reception'||low.includes('reception')) return 'reception';
  return '';
}
function rsvpEventLabel(value) {
  const key=rsvpEventKey(value);
  return key?RSVP_EVENT_LABELS[key]:String(value??'').trim().slice(0,80);
}
function parseRsvpTimestamp(value) {
  if(typeof value==='number'&&Number.isFinite(value)) return value;
  const text=String(value??'').trim();
  if(!text) return Date.now();
  const m=text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(Z|[+-]\d{2}:?\d{2})?$/i);
  if(m) {
    const [,y,mo,d,h,mi,s,z]=m;
    const wall=Date.UTC(Number(y),Number(mo)-1,Number(d),Number(h),Number(mi),Number(s||0));
    if(!z) return wall-7*3600000;
    if(z.toUpperCase()==='Z') return wall;
    const sign=z[0]==='-'?-1:1;
    const digits=z.slice(1).replace(':','');
    return wall-sign*(Number(digits.slice(0,2))*60+Number(digits.slice(2)))*60000;
  }
  const parsed=Date.parse(text);
  return Number.isFinite(parsed)?parsed:Date.now();
}
function formatJakartaTimestamp(ms) {
  const d=new Date(ms+7*3600000);
  const pad=n=>String(n).padStart(2,'0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth()+1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
function sanitizeRsvpHistoryItem(item, fallbackIndex=0) {
  if(!item||typeof item!=='object') return null;
  const guestCode=safeGuestBookCode(item.guestCode??item.code);
  const name=String(item.name??item.invitedAs??'').trim().slice(0,120);
  const attendance=item.attendance==='not-attending'?'not-attending':(item.attendance==='attending'?'attending':'');
  if(!guestCode||!name||!attendance) return null;
  const submittedAtRaw=String(item.submittedAt??'').trim();
  const submittedTs=parseRsvpTimestamp(item.submittedTs??submittedAtRaw);
  const submittedAt=submittedAtRaw||formatJakartaTimestamp(submittedTs);
  const rawReq=String(item.requestId??'').trim().slice(0,80);
  const requestId=/^[a-zA-Z0-9_-]{8,80}$/.test(rawReq)?rawReq:`hist-${guestCode.toLowerCase()}-${submittedTs}-${fallbackIndex}`;
  const action=item.action==='update'?'update':'create';
  const guestsRaw=Number.parseInt(String(item.guests??0),10);
  const guests=attendance==='attending'?(Number.isInteger(guestsRaw)&&guestsRaw>=0&&guestsRaw<=100?guestsRaw:1):0;
  const events=attendance==='attending'?rsvpEventLabel(item.events):'';
  const privateNote=String(item.privateNote??item.message??'').trim().slice(0,500);
  const invitedAs=String(item.invitedAs??name).trim().slice(0,120);
  const page=String(item.page??'').trim().slice(0,300);
  return {requestId,submittedAt,submittedTs,guestCode,action,name,attendance,guests,events,privateNote,invitedAs,page};
}
function rsvpHistoryRow(row) {
  return {
    requestId:row.request_id,
    submittedAt:row.submitted_at,
    submittedTs:Number(row.submitted_ts)||0,
    guestCode:row.guest_code,
    action:row.action==='update'?'update':'create',
    name:row.name,
    attendance:row.attendance,
    guests:Number(row.guests)||0,
    events:row.events||'',
    privateNote:row.private_note||'',
    invitedAs:row.invited_as||row.name,
    page:row.page||''
  };
}
async function pushRsvpToSheet(env,payload) {
  const endpoint=String(env.RSVP_ENDPOINT||'').trim();
  const secret=String(env.SYNC_SECRET||'').trim();
  if(!endpoint||!secret) return {synced:false,reason:'unconfigured'};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),12000);
  try {
    const response=await fetch(endpoint,{
      method:'POST',redirect:'follow',signal:controller.signal,
      headers:{'Content-Type':'text/plain;charset=utf-8'},
      body:JSON.stringify({type:'rsvp-admin',secret,...payload})
    });
    const text=await response.text();
    let parsed=null;
    try{parsed=JSON.parse(text);}catch{}
    if(response.ok&&parsed&&parsed.ok===true) return {synced:true};
    return {synced:false,reason:(parsed&&parsed.error)||`HTTP ${response.status}`};
  } catch(error) {
    return {synced:false,reason:error?.name==='AbortError'?'timeout':'network'};
  } finally { clearTimeout(timer); }
}
export async function sha256(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))), b=>b.toString(16).padStart(2,'0')).join('');
}
export function validateSnapshot(body) {
  if (!body || !Array.isArray(body.guests) || body.guests.length>10000 || !Number.isSafeInteger(body.version)) throw Error('Invalid snapshot');
  if (!Array.isArray(body.gifts) || !Array.isArray(body.wishlist)) throw Error('Invalid content');
  if (body.gifts.length>200 || body.wishlist.length>1000) throw Error('Invalid content');
  if (body.wishes!==undefined&&(!Array.isArray(body.wishes)||body.wishes.length>5000)) throw Error('Invalid wishes');
  const seen=new Set();
  return {
    guests: body.guests.map(row=>{
      if (!row || !/^[a-f0-9]{64}$/.test(row.codeHash) || seen.has(row.codeHash) || typeof row.name!=='string' || !row.name.trim() || row.name.length>100 || !Number.isInteger(row.maxGuests) || row.maxGuests<1 || row.maxGuests>100 || typeof row.revoked!=='boolean') throw Error('Invalid guest row');
      seen.add(row.codeHash);
      if(row.cameraExposures!==undefined&&(!Number.isInteger(row.cameraExposures)||row.cameraExposures<0||row.cameraExposures>1200))throw Error('Invalid guest row');
      return {codeHash:row.codeHash,name:row.name.trim(),maxGuests:row.maxGuests,cameraExposures:row.cameraExposures??0,revoked:row.revoked?1:0};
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
    guestBook: Array.isArray(body.guestBook) ? body.guestBook.slice(0,2000) : null,
    rsvpHistory: Array.isArray(body.rsvpHistory) ? body.rsvpHistory.slice(0,5000) : null,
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
      // without a D1 schema migration and appear in /dashboard and the album.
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
        let features=null;
        try{
          const fRow=await env.DB.prepare("SELECT value FROM dashboard_settings WHERE key='dashboard_features'").first();
          if(fRow?.value) features=JSON.parse(fRow.value);
        }catch{}
        return reply({ok:true,gifts,features,wishesSource:wishesOwner,...wishesData});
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
        const guestsDigest=await sha256(guestPayload);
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
        const sameGuests=digestReady&&Boolean(digest)&&digest.guests===guestsDigest;
        const sameContent=digestReady&&Boolean(digest)&&digest.content===contentDigest;
        const sameCamera=digestReady&&Boolean(digest)&&digest.camera===cameraDigest;
        const applyGuests=!sameGuests;
        const applyContent=!sameContent;
        const applyCamera=Boolean(data.camera)&&!sameCamera;
        // The wishlist mirror only has to run when the tab changed, or once
        // after the list changed hands (a takeover or a hand-back clears `mode`).
        const mirrorNeeded=applyContent||(digest?.mode||'')!==source;
        const applyDigest=digestReady&&(applyGuests||applyContent||applyCamera||(digest?.mode||'')!==source);
        const statements=[];
        if(applyGuests) {
          statements.push(
            env.DB.prepare(`DELETE FROM guests WHERE ${condition}
              AND code_hash NOT IN (SELECT json_extract(value,'$.codeHash') FROM json_each(?))`).bind(body.version,guestPayload),
            env.DB.prepare(`INSERT INTO guests(code_hash,name,max_guests,camera_exposures,revoked)
              SELECT json_extract(value,'$.codeHash'),json_extract(value,'$.name'),json_extract(value,'$.maxGuests'),
                json_extract(value,'$.cameraExposures'),json_extract(value,'$.revoked')
              FROM json_each(?) WHERE ${condition}
              ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,max_guests=excluded.max_guests,
                camera_exposures=excluded.camera_exposures,revoked=excluded.revoked
              WHERE guests.name<>excluded.name OR guests.max_guests<>excluded.max_guests
                OR guests.camera_exposures<>excluded.camera_exposures OR guests.revoked<>excluded.revoked`)
              .bind(guestPayload,body.version));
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
          console.log(JSON.stringify({sync:{version:body.version,count:rows.length,guests:applyGuests,content:applyContent,camera:applyCamera,wishlist:source,wishes:wishesOwner,statements:statements.length}}));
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
        // Mirror the Guests tab into guest_book when the sheet includes it,
        // preserving phone numbers and sent checkmarks already saved from /dashboard.
        if(Array.isArray(data.guestBook)&&data.guestBook.length) {
          try {
            const now=Date.now();
            const gbStmts=[];
            for(let i=0;i<data.guestBook.length;i++) {
              const item=data.guestBook[i];
              const name=String(item?.name||'').trim().slice(0,120);
              if(!name) continue;
              const code=safeGuestBookCode(item.code);
              const id=(code?`csv-${code.toLowerCase()}`:`csv-${i+1}-${wishlistId(name)||'guest'}`).slice(0,64);
              const phone=safeGuestBookPhone(item.phone);
              const maxGuests=safeGuestBookCount(item.maxGuests);
              const events=safeGuestBookEvents(item.events);
              const host=String(item.host||'').trim().slice(0,60);
              const language=safeGuestBookLang(item.language);
              const invited=item.invited===true?1:0;
              gbStmts.push(env.DB.prepare(`INSERT INTO guest_book(id,name,phone,max_guests,events,host,language,code,invited,invited_at,created_at,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET name=excluded.name,
                  phone=CASE WHEN excluded.phone<>'' THEN excluded.phone ELSE guest_book.phone END,
                  max_guests=excluded.max_guests,
                  events=CASE WHEN excluded.events<>'both' THEN excluded.events ELSE guest_book.events END,
                  host=CASE WHEN excluded.host<>'' THEN excluded.host ELSE guest_book.host END,
                  language=excluded.language,code=excluded.code,
                  invited=CASE WHEN guest_book.invited=1 THEN 1 ELSE excluded.invited END,
                  invited_at=COALESCE(guest_book.invited_at,excluded.invited_at),
                  updated_at=excluded.updated_at`)
                .bind(id,name,phone,maxGuests,events,host,language,code,invited,invited?now:null,now-i*1000,now));
            }
            for(let offset=0;offset<gbStmts.length;offset+=80) {
              await env.DB.batch(gbStmts.slice(offset,offset+80));
            }
          } catch { /* Missing guest_book table on an un-migrated DB must not break /sync. */ }
        }
        // Mirror RSVP History from Google Sheets into rsvp_history so the
        // dashboard always reflects live guest RSVPs and manual Sheet edits.
        if(Array.isArray(data.rsvpHistory)&&data.rsvpHistory.length) {
          try {
            const rhStmts=[];
            for(let i=0;i<data.rsvpHistory.length;i++) {
              const entry=sanitizeRsvpHistoryItem(data.rsvpHistory[i],i);
              if(!entry) continue;
              rhStmts.push(env.DB.prepare(`INSERT INTO rsvp_history(request_id,submitted_at,submitted_ts,guest_code,action,name,attendance,guests,events,private_note,invited_as,page)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(request_id) DO UPDATE SET submitted_at=excluded.submitted_at,submitted_ts=excluded.submitted_ts,
                  guest_code=excluded.guest_code,action=excluded.action,name=excluded.name,attendance=excluded.attendance,
                  guests=excluded.guests,events=excluded.events,private_note=excluded.private_note,
                  invited_as=excluded.invited_as,page=excluded.page`)
                .bind(entry.requestId,entry.submittedAt,entry.submittedTs,entry.guestCode,entry.action,entry.name,entry.attendance,entry.guests,entry.events,entry.privateNote,entry.invitedAs,entry.page));
            }
            for(let offset=0;offset<rhStmts.length;offset+=80) {
              await env.DB.batch(rhStmts.slice(offset,offset+80));
            }
          } catch { /* Missing rsvp_history table on an un-migrated DB must not break /sync. */ }
        }
        return reply({ok:true,count:rows.length,wishlist:wishlist?'edge':'sheet',wishes:wishesOwner,applied:{guests:applyGuests,content:applyContent,camera:applyCamera,statements:statements.length}});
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
        const hash=await sha256(code);
        let row;
        try {
          row=await env.DB.prepare('SELECT s.synced_at,g.name,g.max_guests,g.revoked,c.gifts,c.wishlist FROM sync_state s LEFT JOIN guests g ON g.code_hash=? LEFT JOIN content c ON c.id=1 WHERE s.id=1').bind(hash).first();
        } catch {
          // The content table is missing, so this database predates the
          // mirror. Answer as unavailable and let the page read the sheet.
          return reply({ok:false,unavailable:true},503);
        }
        if(!row || !row.gifts || Date.now()-row.synced_at>Number(env.MAX_SYNC_AGE_SECONDS||900)*1000) return reply({ok:false,unavailable:true},503);
        if(!row.name || row.revoked) return reply({ok:false,error:'Invalid invitation'},403);
        // Once the edge owns the wishlist the list and its claims come straight
        // from D1. Before that, the sheet's mirrored copy is used unchanged.
        const source=await wishlistSource(env);
        // The page needs to know whether the guestbook is still in the sheet,
        // because writes go to a different place in each mode.
        const wishesOwner=await wishesSource(env);
        // The guest's own wish lives at the edge as soon as it owns the
        // guestbook, whether or not the wishlist has been taken over too.
        let ownWishRow=null;
        if(wishesOwner==='edge') { try { ownWishRow=await readOwnWish(env,hash); } catch { ownWishRow=null; } }
        if(source==='edge') {
          let wishlist;
          try { wishlist=await readWishlist(env,hash); }
          catch { return reply({ok:false,unavailable:true},503); }
          return reply({ok:true,guest:{name:row.name,maxGuests:row.max_guests},gifts:JSON.parse(row.gifts),wishlist,source,wishesSource:wishesOwner,wish:ownWishRow});
        }
        // The mirror records who claimed a wish by code hash, so ownership is
        // decided here without the raw code ever reaching the database.
        let wishlist;
        try {wishlist=JSON.parse(row.wishlist);}catch{return reply({ok:false,unavailable:true},503);}
        if(!Array.isArray(wishlist)) return reply({ok:false,unavailable:true},503);
        wishlist=wishlist.filter(item=>item&&item.hidden!==true).map(item=>({
          id:item.id,name:item.name,description:item.description,image:item.image,
          link:item.link,price:item.price,claimed:Boolean(item.claimed),
          mine:Boolean(item.claimedByHash)&&item.claimedByHash===hash
        }));
        return reply({ok:true,guest:{name:row.name,maxGuests:row.max_guests},gifts:JSON.parse(row.gifts),wishlist,source:'sheet',wishesSource:wishesOwner,wish:ownWishRow});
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
      // Private Guest Book (dashboard): track guest names, phone numbers, party
      // sizes, invited events, hosts, personal invite codes and WhatsApp send status.
      if(path==='/guestbook/admin' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        try {
          const rows=await env.DB.prepare(`SELECT id,name,phone,max_guests,events,host,language,code,invited,invited_at,created_at
            FROM guest_book ORDER BY created_at DESC, name ASC`).all();
          return reply({ok:true,items:(rows.results||[]).map(guestBookRow)});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/guestbook/admin/save' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        const name=String(body?.name||'').trim().slice(0,120);
        if(!body||!name) return reply({ok:false,error:'A guest needs a name'},400);
        const rawId=String(body.id||'').trim();
        const phone=safeGuestBookPhone(body.phone);
        const maxGuests=safeGuestBookCount(body.maxGuests);
        const events=safeGuestBookEvents(body.events);
        const host=String(body.host||'').trim().slice(0,60);
        const language=safeGuestBookLang(body.language);
        const now=Date.now();
        try {
          const existing=/^[a-zA-Z0-9_-]{4,64}$/.test(rawId)
            ? await env.DB.prepare('SELECT id,code,invited,invited_at,created_at FROM guest_book WHERE id=?').bind(rawId).first()
            : null;
          const code=safeGuestBookCode(body.code)||existing?.code||generateGuestCode();
          const id=existing?.id||(/^[a-zA-Z0-9_-]{4,64}$/.test(rawId)?rawId:`csv-${code.toLowerCase()}`);
          const invited=typeof body.invited==='boolean'?(body.invited?1:0):(existing?Number(existing.invited):0);
          const invitedAt=invited?(existing?.invited_at||now):null;
          const createdAt=existing?.created_at||now;
          await env.DB.prepare(`INSERT INTO guest_book(id,name,phone,max_guests,events,host,language,code,invited,invited_at,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,phone=excluded.phone,max_guests=excluded.max_guests,
              events=excluded.events,host=excluded.host,language=excluded.language,code=excluded.code,
              invited=excluded.invited,invited_at=excluded.invited_at,updated_at=excluded.updated_at`)
            .bind(id,name,phone,maxGuests,events,host,language,code,invited,invitedAt,createdAt,now).run();
          const saved=guestBookRow(await env.DB.prepare('SELECT id,name,phone,max_guests,events,host,language,code,invited,invited_at,created_at FROM guest_book WHERE id=?').bind(id).first());
          // Mirror directly into D1 `guests` so new/edited invitations validate
          // immediately without waiting for Google Sheets sync.
          if(saved.code) {
            try {
              const codeHash=await sha256(saved.code);
              await env.DB.prepare(`INSERT INTO guests(code_hash,name,max_guests,camera_exposures,revoked) VALUES(?,?,?,0,0)
                ON CONFLICT(code_hash) DO UPDATE SET name=excluded.name,max_guests=excluded.max_guests,revoked=0`)
                .bind(codeHash,saved.name.slice(0,100),saved.maxGuests).run();
            } catch {}
          }
          const sheet=await pushGuestBookToSheet(env,'save',saved);
          return reply({ok:true,item:saved,sheetSynced:sheet.synced,sheetError:sheet.synced?'':sheet.reason});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/guestbook/admin/toggle' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        const id=String(body?.id||'').trim();
        if(!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) return reply({ok:false,error:'Invalid guest'},400);
        try {
          const existing=await env.DB.prepare('SELECT invited,invited_at FROM guest_book WHERE id=?').bind(id).first();
          if(!existing) return reply({ok:false,error:'Guest not found'},404);
          const invited=typeof body.invited==='boolean'?(body.invited?1:0):(existing.invited?0:1);
          const now=Date.now();
          const invitedAt=invited?(existing.invited_at||now):null;
          await env.DB.prepare('UPDATE guest_book SET invited=?,invited_at=?,updated_at=? WHERE id=?').bind(invited,invitedAt,now,id).run();
          const saved=guestBookRow(await env.DB.prepare('SELECT id,name,phone,max_guests,events,host,language,code,invited,invited_at,created_at FROM guest_book WHERE id=?').bind(id).first());
          const sheet=await pushGuestBookToSheet(env,'toggle',saved);
          return reply({ok:true,item:saved,sheetSynced:sheet.synced,sheetError:sheet.synced?'':sheet.reason});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/guestbook/admin/remove' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        const id=String(body?.id||'').trim();
        if(!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) return reply({ok:false,error:'Invalid guest'},400);
        try {
          const existing=await env.DB.prepare('SELECT id,name,code FROM guest_book WHERE id=?').bind(id).first();
          await env.DB.prepare('DELETE FROM guest_book WHERE id=?').bind(id).run();
          if(existing?.code) {
            try {
              const codeHash=await sha256(existing.code);
              await env.DB.prepare('UPDATE guests SET revoked=1,camera_exposures=0 WHERE code_hash=?').bind(codeHash).run();
            } catch {}
          }
          const sheet=existing?await pushGuestBookToSheet(env,'remove',{id:existing.id,name:existing.name,code:existing.code}):{synced:true};
          return reply({ok:true,sheetSynced:sheet.synced,sheetError:sheet.synced?'':sheet.reason});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/guestbook/admin/import' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        if(!body||!Array.isArray(body.items)||body.items.length>2000) return reply({ok:false,error:'Invalid import list'},400);
        const now=Date.now();
        const stmts=[];
        let count=0;
        for(let i=0;i<body.items.length;i++) {
          const item=body.items[i];
          const name=String(item?.name||'').trim().slice(0,120);
          if(!name) continue;
          const code=safeGuestBookCode(item.code);
          const rawId=String(item.id||'').trim();
          const id=/^[a-zA-Z0-9_-]{4,64}$/.test(rawId)?rawId:(code?`csv-${code.toLowerCase()}`:`csv-${i+1}-${wishlistId(name)||'guest'}`).slice(0,64);
          const phone=safeGuestBookPhone(item.phone);
          const maxGuests=safeGuestBookCount(item.maxGuests);
          const events=safeGuestBookEvents(item.events);
          const host=String(item.host||'').trim().slice(0,60);
          const language=safeGuestBookLang(item.language);
          const invited=item.invited===true?1:0;
          const createdAt=Number.isFinite(Number(item.createdAt))?Number(item.createdAt):(now-i);
          stmts.push(env.DB.prepare(`INSERT INTO guest_book(id,name,phone,max_guests,events,host,language,code,invited,invited_at,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,
              phone=CASE WHEN guest_book.phone<>'' THEN guest_book.phone ELSE excluded.phone END,
              max_guests=excluded.max_guests,events=excluded.events,host=excluded.host,
              language=excluded.language,code=excluded.code,
              invited=CASE WHEN guest_book.invited=1 THEN 1 ELSE excluded.invited END,
              invited_at=COALESCE(guest_book.invited_at,excluded.invited_at),
              updated_at=excluded.updated_at`)
            .bind(id,name,phone,maxGuests,events,host,language,code,invited,invited?now:null,createdAt,now));
          count++;
        }
        try {
          for(let offset=0;offset<stmts.length;offset+=80) {
            await env.DB.batch(stmts.slice(offset,offset+80));
          }
          return reply({ok:true,imported:count});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/guestbook/admin/template' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        try {
          const row=await env.DB.prepare("SELECT value FROM dashboard_settings WHERE key='whatsapp_invite_template'").first();
          return reply({ok:true,template:row?.value||''});
        } catch { return reply({ok:true,template:''}); }
      }
      if(path==='/guestbook/admin/template' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        if(!body || typeof body.template!=='string') return reply({ok:false,error:'Template must be a string'},400);
        const template=body.template.replace(/\r\n/g,'\n').slice(0,4000);
        const now=Date.now();
        try {
          await env.DB.prepare('CREATE TABLE IF NOT EXISTS dashboard_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT "", updated_at INTEGER NOT NULL)').run();
          await env.DB.prepare(`INSERT INTO dashboard_settings(key,value,updated_at) VALUES('whatsapp_invite_template',?,?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).bind(template,now).run();
          return reply({ok:true,template});
        } catch { return reply({ok:false,error:'Could not save template'},500); }
      }
      if(path==='/dashboard/admin/settings' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        try {
          const row=await env.DB.prepare("SELECT value FROM dashboard_settings WHERE key='dashboard_features'").first();
          return reply({ok:true,features:row?.value?JSON.parse(row.value):null});
        } catch { return reply({ok:true,features:null}); }
      }
      if(path==='/dashboard/admin/settings' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        if(!body || typeof body.features!=='object' || !body.features) return reply({ok:false,error:'Invalid features payload'},400);
        const clean={
          photos:body.features.photos!==false,
          wishes:body.features.wishes!==false,
          rsvpHistory:body.features.rsvpHistory!==false,
          wishlist:body.features.wishlist!==false
        };
        const now=Date.now();
        try {
          await env.DB.prepare('CREATE TABLE IF NOT EXISTS dashboard_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT "", updated_at INTEGER NOT NULL)').run();
          await env.DB.prepare(`INSERT INTO dashboard_settings(key,value,updated_at) VALUES('dashboard_features',?,?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).bind(JSON.stringify(clean),now).run();
          return reply({ok:true,features:clean});
        } catch { return reply({ok:false,error:'Could not save settings'},500); }
      }
      // Private RSVP History (dashboard): read full history mirrored from the
      // Sheet, bulk-import CSV snapshots, and record/update RSVPs to both D1
      // and Google Sheets (`RSVP History` + `RSVP` tabs).
      if(path==='/rsvp/admin' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        try {
          const rows=await env.DB.prepare(`SELECT request_id,submitted_at,submitted_ts,guest_code,action,name,attendance,guests,events,private_note,invited_as,page
            FROM rsvp_history ORDER BY submitted_ts DESC, rowid DESC`).all();
          return reply({ok:true,items:(rows.results||[]).map(rsvpHistoryRow)});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/rsvp/admin/record' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        const code=safeGuestBookCode(body?.code);
        const attendance=body?.attendance==='not-attending'?'not-attending':(body?.attendance==='attending'?'attending':'');
        if(!code||!attendance) return reply({ok:false,error:'Select a guest and attendance status'},400);
        try {
          const guest=await env.DB.prepare('SELECT id,name,max_guests,code FROM guest_book WHERE UPPER(code)=UPPER(?)').bind(code).first();
          if(!guest) return reply({ok:false,error:'Guest code not found in Guest Book'},404);
          const maxGuests=Number(guest.max_guests)||2;
          const reqGuests=Number.parseInt(String(body.guests??1),10);
          const guests=attendance==='attending'?Math.max(1,Math.min(maxGuests,Number.isInteger(reqGuests)?reqGuests:1)):0;
          const eventKey=attendance==='attending'?(rsvpEventKey(body.events)||'reception'):'';
          const eventsLabel=eventKey?RSVP_EVENT_LABELS[eventKey]:'';
          const privateNote=String(body.privateNote??'').trim().slice(0,500);
          const prev=await env.DB.prepare('SELECT request_id FROM rsvp_history WHERE UPPER(guest_code)=UPPER(?) LIMIT 1').bind(guest.code).first();
          const action=prev?'update':'create';
          const now=Date.now();
          const submittedAt=formatJakartaTimestamp(now);
          const requestId=crypto.randomUUID();
          await env.DB.prepare(`INSERT INTO rsvp_history(request_id,submitted_at,submitted_ts,guest_code,action,name,attendance,guests,events,private_note,invited_as,page)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(requestId,submittedAt,now,guest.code,action,guest.name,attendance,guests,eventsLabel,privateNote,guest.name,'dashboard').run();
          const saved=rsvpHistoryRow(await env.DB.prepare('SELECT request_id,submitted_at,submitted_ts,guest_code,action,name,attendance,guests,events,private_note,invited_as,page FROM rsvp_history WHERE request_id=?').bind(requestId).first());
          try {
            const codeHash=await sha256(guest.code);
            await env.DB.prepare('UPDATE guests SET camera_exposures=? WHERE code_hash=?')
              .bind(attendance==='attending'?guests*12:0,codeHash).run();
          } catch {}
          const sheet=await pushRsvpToSheet(env,{
            code:guest.code,requestId,attendance,guests,events:eventKey,message:privateNote,page:'dashboard'
          });
          return reply({ok:true,item:saved,sheetSynced:sheet.synced,sheetError:sheet.synced?'':sheet.reason});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/rsvp/admin/import' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        if(!body||!Array.isArray(body.items)||body.items.length>5000) return reply({ok:false,error:'Invalid import list'},400);
        const stmts=[];
        let count=0;
        for(let i=0;i<body.items.length;i++) {
          const entry=sanitizeRsvpHistoryItem(body.items[i],i);
          if(!entry) continue;
          stmts.push(env.DB.prepare(`INSERT INTO rsvp_history(request_id,submitted_at,submitted_ts,guest_code,action,name,attendance,guests,events,private_note,invited_as,page)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(request_id) DO UPDATE SET submitted_at=excluded.submitted_at,submitted_ts=excluded.submitted_ts,
              guest_code=excluded.guest_code,action=excluded.action,name=excluded.name,attendance=excluded.attendance,
              guests=excluded.guests,events=excluded.events,private_note=excluded.private_note,
              invited_as=excluded.invited_as,page=excluded.page`)
            .bind(entry.requestId,entry.submittedAt,entry.submittedTs,entry.guestCode,entry.action,entry.name,entry.attendance,entry.guests,entry.events,entry.privateNote,entry.invitedAs,entry.page));
          count++;
        }
        try {
          for(let offset=0;offset<stmts.length;offset+=80) {
            await env.DB.batch(stmts.slice(offset,offset+80));
          }
          return reply({ok:true,imported:count});
        } catch { return reply({ok:false,error:'Run the updated schema.sql first'},503); }
      }
      if(path==='/guestbook/admin/template' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        try {
          const row=await env.DB.prepare("SELECT value FROM dashboard_settings WHERE key='whatsapp_invite_template'").first();
          return reply({ok:true,template:row?.value||''});
        } catch { return reply({ok:true,template:''}); }
      }
      if(path==='/guestbook/admin/template' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        if(!body || typeof body.template!=='string') return reply({ok:false,error:'Template must be a string'},400);
        const template=body.template.replace(/\r\n/g,'\n').slice(0,4000);
        const now=Date.now();
        try {
          await env.DB.prepare('CREATE TABLE IF NOT EXISTS dashboard_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT "", updated_at INTEGER NOT NULL)').run();
          await env.DB.prepare(`INSERT INTO dashboard_settings(key,value,updated_at) VALUES('whatsapp_invite_template',?,?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).bind(template,now).run();
          return reply({ok:true,template});
        } catch { return reply({ok:false,error:'Could not save template'},500); }
      }
      if(path==='/dashboard/admin/settings' && request.method==='GET') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        try {
          const row=await env.DB.prepare("SELECT value FROM dashboard_settings WHERE key='dashboard_features'").first();
          return reply({ok:true,features:row?.value?JSON.parse(row.value):null});
        } catch { return reply({ok:true,features:null}); }
      }
      if(path==='/dashboard/admin/settings' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        const body=await request.json().catch(()=>null);
        if(!body || typeof body.features!=='object' || !body.features) return reply({ok:false,error:'Invalid features payload'},400);
        const clean={
          photos:body.features.photos!==false,
          wishes:body.features.wishes!==false,
          rsvpHistory:body.features.rsvpHistory!==false,
          wishlist:body.features.wishlist!==false
        };
        const now=Date.now();
        try {
          await env.DB.prepare('CREATE TABLE IF NOT EXISTS dashboard_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT "", updated_at INTEGER NOT NULL)').run();
          await env.DB.prepare(`INSERT INTO dashboard_settings(key,value,updated_at) VALUES('dashboard_features',?,?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`).bind(JSON.stringify(clean),now).run();
          return reply({ok:true,features:clean});
        } catch { return reply({ok:false,error:'Could not save settings'},500); }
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
      if(path==='/rsvp' && request.method==='GET') {
        if(!env.RSVP_ENDPOINT) return reply({ok:false,error:'Not configured'},503);
        const incoming=new URL(request.url);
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
