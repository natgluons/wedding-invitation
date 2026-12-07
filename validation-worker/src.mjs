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
    // Gifts and the wishlist are built and sanitised by Apps Script, which
    // already drops hidden rows and unsafe links. Only their size is bounded
    // here, so a broken sheet cannot bloat the edge copy.
    gifts: JSON.stringify(body.gifts),
    wishlist: JSON.stringify(body.wishlist),
    camera: parseSchedule(body.camera)
  };
}
async function authorized(request,secret) {
  if (!secret) return false;
  return await sha256(request.headers.get('Authorization')||'') === await sha256('Bearer '+secret);
}
// The dashboard signs in with a username and password instead of handling the
// Worker secret in the browser. Both credentials are hashed before comparing
// so the check does not leak a matching prefix. Set CAMERA_ADMIN_USER and
// CAMERA_ADMIN_PASSWORD as Worker secrets to replace the admin/password
// defaults; the long-lived CAMERA_ADMIN_SECRET bearer still works for scripts.
async function adminAuthorized(request,env) {
  if (await authorized(request,env.CAMERA_ADMIN_SECRET)) return true;
  const match=(request.headers.get('Authorization')||'').match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if(!match) return false;
  let decoded;
  try{decoded=atob(match[1]);}catch{return false;}
  const separator=decoded.indexOf(':');
  if(separator<0) return false;
  const user=decoded.slice(0,separator),password=decoded.slice(separator+1);
  const expectedUser=env.CAMERA_ADMIN_USER||'admin';
  const expectedPassword=env.CAMERA_ADMIN_PASSWORD||'password';
  return await sha256(user)===await sha256(expectedUser)&&await sha256(password)===await sha256(expectedPassword);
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
        const all=new URL(request.url).searchParams.get('all')==='1';
        const schedule=await cameraSchedule(env);
        const override=await env.DB.prepare('SELECT mode FROM camera_reveal_override WHERE id=1').first();
        // The default listing stays focused on pending moderation; the album
        // dashboard asks for `all=1` so it can add and remove any photo.
        const photos=await env.DB.prepare(`SELECT id,created_at AS createdAt,byte_size AS byteSize,status FROM camera_photos WHERE ${all?'1=1':"status='pending'"} ORDER BY created_at ${all?'DESC':'ASC'}`).all();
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
        if(!body||!['approve','reject','remove'].includes(body.action)||!/^([a-f0-9-]{36})$/.test(body.id||''))return reply({ok:false,error:'Invalid moderation request'},400);
        // `remove` deletes a photo in any state, which is what the album
        // dashboard uses. `reject` remains the pending-only takedown path.
        if(body.action==='remove'){
          const object=await env.DB.prepare('SELECT object_key FROM camera_photos WHERE id=?').bind(body.id).first();
          if(!object)return reply({ok:false,error:'Photo not found'},404);
          await env.PHOTOS.delete(object.object_key);
          await env.DB.prepare('DELETE FROM camera_photos WHERE id=?').bind(body.id).run();
          return reply({ok:true});
        }
        const changed=await env.DB.prepare('UPDATE camera_photos SET status=? WHERE id=? AND status=\'pending\'').bind(body.action==='approve'?'approved':'rejected',body.id).run();
        if(!changed.meta?.changes)return reply({ok:false,error:'Photo is no longer awaiting moderation'},404);
        if(body.action==='reject'){
          const object=await env.DB.prepare('SELECT object_key FROM camera_photos WHERE id=?').bind(body.id).first();
          if(object)await env.PHOTOS.delete(object.object_key);
          await env.DB.prepare('DELETE FROM camera_photos WHERE id=?').bind(body.id).run();
        }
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
        try{await env.DB.prepare('INSERT INTO camera_photos(id,code_hash,object_key,content_type,byte_size,created_at) VALUES(?,?,?,?,?,?)').bind(id,hash,key,type,data.byteLength,Date.now()).run();}
        catch(error){await env.PHOTOS.delete(key);if(String(error).includes('exposure quota exhausted'))return reply({ok:false,error:'No exposures remain'},409);throw error;}
        try{await env.PHOTOS.put(key,data,{httpMetadata:{contentType:type}});}
        catch(error){await env.DB.prepare('DELETE FROM camera_photos WHERE id=? AND status=\'pending\'').bind(id).run();throw error;}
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
        return reply({ok:true,count:rows.length});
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
        // The mirror records who claimed a wish by code hash, so ownership is
        // decided here without the raw code ever reaching the database.
        let wishlist;
        try {wishlist=JSON.parse(row.wishlist);}catch{return reply({ok:false,unavailable:true},503);}
        if(!Array.isArray(wishlist)) return reply({ok:false,unavailable:true},503);
        wishlist=wishlist.map(item=>({
          id:item.id,name:item.name,description:item.description,image:item.image,
          link:item.link,price:item.price,claimed:Boolean(item.claimed),
          mine:Boolean(item.claimedByHash)&&item.claimedByHash===hash
        }));
        return reply({ok:true,guest:{name:row.name,maxGuests:row.max_guests},gifts:JSON.parse(row.gifts),wishlist});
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
