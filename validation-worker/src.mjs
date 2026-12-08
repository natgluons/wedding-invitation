const headers = {
  'Content-Type':'application/json; charset=utf-8',
  'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':'Content-Type, Authorization, X-Invitation-Code',
  'X-Content-Type-Options':'nosniff'
};
const reply = (body, status=200) => Response.json(body,{status,headers});
// Album-dashboard uploads are not tied to a guest invitation. The sentinel
// owner keeps them out of every guest's exposure count; schema.sql exempts it
// from the quota trigger.
const ALBUM_ADMIN_OWNER = 'album-admin';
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
function publicWishlistItem(item,hash) {
  return {id:item.id,name:item.name,description:item.description,image:item.image,
    link:item.link,price:item.price,
    claimed:Boolean(item.claimed_by_hash),
    mine:Boolean(item.claimed_by_hash)&&item.claimed_by_hash===hash};
}
async function readWishlist(env,hash) {
  const rows=await env.DB.prepare('SELECT id,name,description,image,link,price,claimed_by_hash FROM wishlist_items WHERE hidden=0 ORDER BY sort, name').all();
  return (rows.results||[]).map(item=>publicWishlistItem(item,hash));
}
// Rewrites the local copy from one snapshot. Rows the sheet dropped are
// removed; claims come from the sheet, because that is who owns them until the
// takeover. Guards on the snapshot version keep a late sync from undoing a
// newer one, exactly like the guest table.
function mirrorWishlistStatements(env,items,version) {
  const condition='NOT EXISTS (SELECT 1 FROM sync_state WHERE id=1 AND source_version>?)';
  const payload=JSON.stringify(items);
  return [
    env.DB.prepare(`DELETE FROM wishlist_items WHERE ${condition} AND id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))`).bind(version,payload),
    env.DB.prepare(`INSERT INTO wishlist_items(id,name,description,image,link,price,hidden,sort,created_at,updated_at,claimed_by_hash,claim_id,claimed_at)
      SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.description'),json_extract(value,'$.image'),
        json_extract(value,'$.link'),json_extract(value,'$.price'),json_extract(value,'$.hidden'),json_extract(value,'$.sort'),?,?,json_extract(value,'$.claimedByHash'),'',NULL
      FROM json_each(?) WHERE ${condition}
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,image=excluded.image,link=excluded.link,
        price=excluded.price,hidden=excluded.hidden,sort=excluded.sort,updated_at=excluded.updated_at,claimed_by_hash=excluded.claimed_by_hash
      WHERE ${condition}`).bind(Date.now(),Date.now(),payload,version,version)
  ];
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
export async function sha256(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))), b=>b.toString(16).padStart(2,'0')).join('');
}
export function validateSnapshot(body) {
  if (!body || !Array.isArray(body.guests) || body.guests.length>10000 || !Number.isSafeInteger(body.version)) throw Error('Invalid snapshot');
  if (!Array.isArray(body.gifts) || !Array.isArray(body.wishlist)) throw Error('Invalid content');
  if (body.gifts.length>200 || body.wishlist.length>1000) throw Error('Invalid content');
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
      if(path==='/sync' && request.method==='POST') {
        if(!await authorized(request,env.SYNC_SECRET)) return reply({ok:false,error:'Unauthorized'},401);
        const text=await request.text();
        if(text.length>2000000) return reply({ok:false,error:'Snapshot too large'},413);
        let body,data;
        try {body=JSON.parse(text);data=validateSnapshot(body);}catch{return reply({ok:false,error:'Invalid snapshot'},400);}
        const rows=data.guests;
        const previous=await env.DB.prepare('SELECT source_version FROM sync_state WHERE id=1').first();
        if(previous && body.version<previous.source_version) return reply({ok:false,error:'Stale snapshot'},409);
        // Four statements in a transaction; stale concurrent snapshots cannot replace newer data.
        const condition='NOT EXISTS (SELECT 1 FROM sync_state WHERE id=1 AND source_version>?)';
        await env.DB.batch([
          env.DB.prepare('DELETE FROM guests WHERE '+condition).bind(body.version),
          env.DB.prepare(`INSERT INTO guests(code_hash,name,max_guests,camera_exposures,revoked) SELECT json_extract(value,'$.codeHash'),json_extract(value,'$.name'),json_extract(value,'$.maxGuests'),json_extract(value,'$.cameraExposures'),json_extract(value,'$.revoked') FROM json_each(?) WHERE ${condition}`).bind(JSON.stringify(rows),body.version),
          env.DB.prepare(`INSERT INTO content(id,gifts,wishlist) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET gifts=excluded.gifts,wishlist=excluded.wishlist WHERE ${condition}`).bind(data.gifts,data.wishlist,body.version),
          ...(data.camera?[
            env.DB.prepare(`INSERT INTO camera_schedule(id,camera_open_at,album_reveal_at) SELECT 1,?,? WHERE NOT EXISTS(SELECT 1 FROM camera_schedule WHERE id=1) AND ${condition}`).bind(data.camera.openAt,data.camera.revealAt,body.version),
            env.DB.prepare(`UPDATE camera_schedule SET camera_open_at=?,album_reveal_at=? WHERE id=1 AND ${condition}`).bind(data.camera.openAt,data.camera.revealAt,body.version),
            env.DB.prepare(`INSERT INTO camera_close(id,camera_close_at) SELECT 1,? WHERE NOT EXISTS(SELECT 1 FROM camera_close WHERE id=1) AND ${condition}`).bind(data.camera.closeAt,body.version),
            env.DB.prepare(`UPDATE camera_close SET camera_close_at=? WHERE id=1 AND ${condition}`).bind(data.camera.closeAt,body.version)
          ]:[]),
          env.DB.prepare('INSERT INTO sync_state(id,synced_at,source_version) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET synced_at=excluded.synced_at,source_version=excluded.source_version WHERE excluded.source_version>=sync_state.source_version').bind(Date.now(),body.version)
        ]);
        // While the sheet owns the wishlist, every sync refreshes a full copy
        // here. Claims still go to Apps Script, so this stays a mirror; the
        // copy is what makes the takeover a single click with nothing to
        // import by hand.
        const wishlist=(await wishlistSource(env))==='edge';
        if(!wishlist&&await wishlistReady(env)) {
          await env.DB.batch(mirrorWishlistStatements(env,data.wishlistItems,body.version));
        }
        return reply({ok:true,count:rows.length,wishlist:wishlist?'edge':'sheet'});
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
        if(source==='edge') {
          let wishlist;
          try { wishlist=await readWishlist(env,hash); }
          catch { return reply({ok:false,unavailable:true},503); }
          return reply({ok:true,guest:{name:row.name,maxGuests:row.max_guests},gifts:JSON.parse(row.gifts),wishlist,source});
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
        return reply({ok:true,guest:{name:row.name,maxGuests:row.max_guests},gifts:JSON.parse(row.gifts),wishlist,source:'sheet'});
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
        const rows=await env.DB.prepare(`SELECT w.id,w.name,w.description,w.image,w.link,w.price,w.hidden,w.sort,w.claimed_at AS claimedAt,w.claimed_by_hash AS claimedByHash,g.name AS claimedBy
          FROM wishlist_items w LEFT JOIN guests g ON g.code_hash=w.claimed_by_hash ORDER BY w.sort, w.name`).all();
        return reply({ok:true,source:await wishlistSource(env),items:(rows.results||[]).map(item=>({
          id:item.id,name:item.name,description:item.description,image:item.image,link:item.link,price:item.price,
          hidden:Boolean(item.hidden),sort:item.sort,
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
        await env.DB.prepare(`INSERT INTO wishlist_items(id,name,description,image,link,price,hidden,sort,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,image=excluded.image,link=excluded.link,
            price=excluded.price,hidden=excluded.hidden,sort=excluded.sort,updated_at=excluded.updated_at`)
          .bind(id,name,String(body.description||'').trim().slice(0,500),safeImageUrl(body.image),safeLinkUrl(body.link),
            String(body.price||'').trim().slice(0,40),body.hidden===true?1:0,sort,now,now).run();
        return reply({ok:true,id});
      }
      if(path==='/wishlist/admin/remove' && request.method==='POST') {
        if(!await adminAuthorized(request,env)) return reply({ok:false,error:'Unauthorized'},401);
        if((await wishlistSource(env))!=='edge') return reply({ok:false,error:'Take the wishlist over before editing it here'},409);
        const body=await request.json().catch(()=>null);
        if(!body||!/^[a-z0-9_-]{1,64}$/.test(String(body.id||''))) return reply({ok:false,error:'Invalid gift'},400);
        await env.DB.prepare('DELETE FROM wishlist_items WHERE id=?').bind(String(body.id)).run();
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
        return reply({ok:true,source});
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
