// Checks the wishlist takeover: while the sheet owns the list every sync
// mirrors it into D1; one authenticated call swaps the owner; after that the
// guest page reads D1, claims are a single conditional update, and the sheet's
// next sync no longer overwrites them.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{sha256,validateSnapshot} from '../validation-worker/src.mjs';

const sqlite=new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../validation-worker/schema.sql',import.meta.url),'utf8'));

const wrap=(sql,args=[])=>({
  sql,args,
  bind(...values){return wrap(sql,values)},
  async first(){return sqlite.prepare(sql).get(...args)||null},
  async all(){return {results:sqlite.prepare(sql).all(...args)}},
  async run(){
    // D1's meta.changes is what the claim path reads to detect a lost race.
    const result=sqlite.prepare(sql).run(...args);
    return {success:true,meta:{changes:Number(result.changes)}};
  }
});

const env={
  SYNC_SECRET:'sync-secret', CAMERA_ADMIN_SECRET:'admin-secret',
  MAX_SYNC_AGE_SECONDS:'900',
  DB:{
    prepare:sql=>wrap(sql),
    async batch(statements){
      sqlite.exec('BEGIN');
      try{for(const {sql,args} of statements) sqlite.prepare(sql).run(...args); sqlite.exec('COMMIT');}
      catch(error){sqlite.exec('ROLLBACK'); throw error;}
      return statements.map(()=>({success:true}));
    }
  }
};

const CODE='GUESTCODE01', OTHER='GUESTCODE02';
const hash=await sha256(CODE), otherHash=await sha256(OTHER);
const adminShell='Bearer '+env.CAMERA_ADMIN_SECRET;
const syncAuth='Bearer '+env.SYNC_SECRET;

const call=(path,body,{auth,method={}}={})=>worker.fetch(new Request('https://edge.test'+path,{
  method:method.method||(body===undefined?'GET':'POST'),
  headers:{'Content-Type':'application/json',...(auth?{Authorization:auth}:{}),...(method.headers||{})},
  body:body===undefined?undefined:JSON.stringify(body)
}),env);

const json=async response=>({status:response.status,body:await response.json()});

const guests=[
  {codeHash:hash,name:'Guest & Family',maxGuests:2,cameraExposures:12,revoked:false},
  {codeHash:otherHash,name:'Other Guest',maxGuests:2,cameraExposures:12,revoked:false}
];
// The sheet sends hidden rows too now, marked as hidden; the guest page must
// still not show them.
const sheetWishlist=[
  {id:'kettle',name:'Kettle',price:'Rp 500.000',link:'https://shop.example/kettle',image:'',description:'',claimed:false,claimedByHash:'',hidden:false},
  {id:'mug',name:'Mug',price:'',link:'',image:'',description:'',claimed:true,claimedByHash:otherHash,hidden:false},
  {id:'secret',name:'Spa weekend',price:'',link:'',image:'',description:'',claimed:false,claimedByHash:'',hidden:true}
];

// A snapshot carries the wishlist in the per-item shape the D1 mirror needs.
const parsed=validateSnapshot({version:10,guests,gifts:[],wishlist:[
  {id:'Bad Id!',name:'Dropped'},{id:'ok',name:'Kept',claimed:false}
]});
assert.deepEqual(parsed.wishlistItems.map(item=>item.id),['ok'],'items with an unusable id are skipped, not fatal');
assert.equal(validateSnapshot({version:1,guests,gifts:[],wishlist:[{id:'x',name:'X',link:'javascript:alert(1)',image:'data:image/png;base64,AA'}]}).wishlistItems[0].link,'','unsafe links are dropped');
assert.equal(validateSnapshot({version:1,guests,gifts:[],wishlist:[{id:'x',name:'X',link:'javascript:alert(1)',image:'data:image/png;base64,AA'}]}).wishlistItems[0].image,'','unsafe images are dropped');

// While the sheet owns the list, an un-migrated or empty database still serves
// the mirrored copy from the content table, exactly as before.
assert.equal((await json(await call('/sync',{version:10,guests,gifts:[],wishlist:sheetWishlist},{auth:syncAuth}))).body.wishlist,'sheet','a first sync keeps the sheet as the wishlist owner');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishlist_items').get().n,3,'the sync filled the local copy, including the hidden row');
let invite=await json(await call('/invite?code='+CODE));
assert.equal(invite.status,200);
assert.deepEqual(invite.body.wishlist.map(item=>item.id),['kettle','mug'],'hidden rows never reach the guest page');
assert.equal(invite.body.wishlist[1].claimed,true);
assert.deepEqual(invite.body.wishlist.map(item=>item.mine),[false,false]);
assert.equal(invite.body.source,'sheet');

// Before the takeover the Worker refuses to write, so the page keeps using
// Apps Script and nothing changes for guests.
let claim=await json(await call('/wishlist/claim',
  {id:'kettle',release:false,requestId:'0b0d4b32-6f0e-4b77-9a6e-2b7a9f5e1c11'},
  {method:{headers:{'X-Invitation-Code':CODE}}}
));
assert.equal(claim.status,409,'claims stay with the sheet until the takeover');
assert.equal(claim.body.error,'The wishlist still lives in the sheet');

// The dashboard refuses to edit a list the sheet still owns: that edit would be
// erased by the next sync, so it must fail loudly instead of silently.
const sheetEdit=await json(await call('/wishlist/admin/save',{id:'kettle',name:'Renamed'},{auth:adminShell}));
assert.equal(sheetEdit.status,409,'editing is refused while the sheet owns the list');
assert.equal((await call('/wishlist/admin/remove',{id:'kettle'},{auth:adminShell})).status,409,'removing is refused while the sheet owns the list');
assert.equal((await call('/wishlist/admin/release',{id:'kettle'},{auth:adminShell})).status,409,'releasing is refused while the sheet owns the list');
assert.equal((await call('/wishlist/admin/claim',{id:'kettle'},{auth:adminShell})).status,409,'admin claims are refused while the sheet owns the list');
assert.equal(sqlite.prepare("SELECT name FROM wishlist_items WHERE id='kettle'").get().name,'Kettle','a refused edit changes nothing');

// Taking over is one authenticated call and needs no import step.
assert.equal((await call('/wishlist/admin/source',{source:'edge'})).status,401,'the takeover needs admin credentials');
const takeOver=await json(await call('/wishlist/admin/source',{source:'edge'},{auth:adminShell}));
assert.equal(takeOver.status,200);
assert.equal(sqlite.prepare('SELECT source FROM wishlist_config WHERE id=1').get().source,'edge');

// The dashboard sees the hidden row and who claimed what, by guest name.
const adminList=await json(await call('/wishlist/admin',undefined,{auth:adminShell}));
assert.deepEqual(adminList.body.items.map(item=>item.id),['kettle','mug','secret'],'the dashboard sees hidden gifts too');
assert.equal(adminList.body.items.find(item=>item.id==='mug').claimedBy,'Other Guest','a claim shows the guest name, not a hash');
assert.ok(!JSON.stringify(adminList.body).includes(otherHash),'the dashboard never receives the raw hash');

// After the takeover the guest page reads D1 and claims land in one update.
invite=await json(await call('/invite?code='+CODE));
assert.equal(invite.body.source,'edge');
assert.deepEqual(invite.body.wishlist.map(item=>item.id),['kettle','mug']);
assert.deepEqual(invite.body.wishlist.map(item=>item.mine),[false,false]);
const firstClaim={id:'kettle',release:false,requestId:'0b0d4b32-6f0e-4b77-9a6e-2b7a9f5e1c11'};
claim=await json(await call('/wishlist/claim',firstClaim,{method:{headers:{'X-Invitation-Code':CODE}}}));
assert.equal(claim.status,200,'a guest claims a gift at the edge');
assert.deepEqual(claim.body,{ok:true,id:'kettle',name:'Kettle',claimed:true});
invite=await json(await call('/invite?code='+CODE));
assert.deepEqual(invite.body.wishlist.map(item=>item.mine),[true,false],'the claimer sees their own claim as theirs');
invite=await json(await call('/invite?code='+OTHER));
assert.deepEqual(invite.body.wishlist.map(item=>item.mine),[false,true],'another guest does not');
assert.equal(invite.body.wishlist[0].claimed,true,'but everyone sees it is taken');

// Repeating the same request is a no-op, not a failure: a retried click after
// a dropped response must not report an error.
claim=await json(await call('/wishlist/claim',firstClaim,{method:{headers:{'X-Invitation-Code':CODE}}}));
assert.equal(claim.status,200);
assert.equal(claim.body.claimed,true);

// Another guest claiming it loses cleanly, and cannot release it either.
claim=await json(await call('/wishlist/claim',{id:'kettle',release:false,requestId:'1c1e5c43-7f1f-4c88-ab7f-3c8b0f6f2d22'},{method:{headers:{'X-Invitation-Code':OTHER}}}));
assert.equal(claim.status,409);
assert.equal(claim.body.byOther,true);
claim=await json(await call('/wishlist/claim',{id:'kettle',release:true,requestId:'2d2f6d54-8a2a-4d99-bc80-4d9c1f7f3e33'},{method:{headers:{'X-Invitation-Code':OTHER}}}));
assert.equal(claim.status,409,'releasing someone else’s claim is refused');
assert.equal(sqlite.prepare("SELECT claimed_by_hash FROM wishlist_items WHERE id='kettle'").get().claimed_by_hash,hash);

// A revoked or unknown invitation cannot claim at all.
assert.equal((await call('/wishlist/claim',firstClaim,{method:{headers:{'X-Invitation-Code':'UNKNOWNCODE'}}})).status,403);
assert.equal((await call('/wishlist/claim',firstClaim,{method:{headers:{'X-Invitation-Code':'short'}}})).status,400);

// The claimer releases it and it becomes available again.
claim=await json(await call('/wishlist/claim',{id:'kettle',release:true,requestId:'3e3a7e65-9b3b-4eaa-cd91-5e0d2a8a4f44'},{method:{headers:{'X-Invitation-Code':CODE}}}));
assert.equal(claim.status,200);
assert.equal(claim.body.claimed,false);
invite=await json(await call('/invite?code='+OTHER));
assert.equal(invite.body.wishlist[0].claimed,false);

// The sheet still syncs after the takeover, but it must not overwrite claims
// the guests made here — that is what makes the migration safe.
claim=await json(await call('/wishlist/claim',firstClaim,{method:{headers:{'X-Invitation-Code':CODE}}}));
assert.equal(claim.body.claimed,true);
const afterTakeover=await json(await call('/sync',{version:11,guests,gifts:[],wishlist:sheetWishlist},{auth:syncAuth}));
assert.equal(afterTakeover.body.wishlist,'edge');
assert.equal(sqlite.prepare("SELECT claimed_by_hash FROM wishlist_items WHERE id='kettle'").get().claimed_by_hash,hash,'a sync after the takeover keeps the edge claim');
// Dashboard editing: add, edit, hide, release, remove.
const saved=await json(await call('/wishlist/admin/save',{name:'Espresso machine',price:'Rp 2.000.000',link:'https://shop.example/espresso',description:'For the kitchen'},{auth:adminShell}));
assert.equal(saved.status,200);
assert.equal(saved.body.id,'espresso-machine','a new gift gets a readable id');
assert.equal(sqlite.prepare("SELECT hidden FROM wishlist_items WHERE id='espresso-machine'").get().hidden,0);

const adminClaim=await json(await call('/wishlist/admin/claim',{id:'espresso-machine'},{auth:adminShell}));
assert.equal(adminClaim.status,200,'the admin can claim a gift');
assert.equal(sqlite.prepare("SELECT claimed_by_hash FROM wishlist_items WHERE id='espresso-machine'").get().claimed_by_hash,'admin');
assert.equal((await call('/wishlist/admin/claim',{id:'espresso-machine'},{auth:adminShell})).status,409,'a claimed gift cannot be claimed twice');
invite=await json(await call('/invite?code='+CODE));
assert.equal(invite.body.wishlist.find(item=>item.id==='espresso-machine').claimed,true,'guests see an admin claim');
claim=await json(await call('/wishlist/claim',
  {id:'espresso-machine',release:true,requestId:'4f4f3d87-753f-4f4c-88a5-a101e03c2448'},
  {method:{headers:{'X-Invitation-Code':CODE}}}
));
assert.equal(claim.status,409,'guests cannot release an admin claim');
await call('/wishlist/admin/release',{id:'espresso-machine'},{auth:adminShell});
assert.equal(sqlite.prepare("SELECT claimed_by_hash FROM wishlist_items WHERE id='espresso-machine'").get().claimed_by_hash,'','the admin can release its own claim');

await call('/wishlist/admin/save',{id:'espresso-machine',name:'Espresso machine',hidden:true},{auth:adminShell});
assert.equal((await json(await call('/invite?code='+CODE))).body.wishlist.some(item=>item.id==='espresso-machine'),false,'hiding a gift removes it from the guest page');
await call('/wishlist/admin/save',{id:'espresso-machine',name:'Espresso machine'},{auth:adminShell});
assert.equal((await json(await call('/invite?code='+CODE))).body.wishlist.some(item=>item.id==='espresso-machine'),true,'showing it again brings it back');

await call('/wishlist/admin/release',{id:'kettle'},{auth:adminShell});
assert.equal(sqlite.prepare("SELECT claimed_by_hash FROM wishlist_items WHERE id='kettle'").get().claimed_by_hash,'','the couple can release a claim from the dashboard');

// Reordering rewrites the whole list so two quick moves cannot interleave.
assert.equal((await json(await call('/invite?code='+CODE))).body.wishlist.map(item=>item.id)[0],'kettle','kettle starts first');
const reorder=await json(await call('/wishlist/admin/reorder',{order:['espresso-machine','mug','kettle','secret']},{auth:adminShell}));
assert.equal(reorder.status,200);
assert.deepEqual((await json(await call('/invite?code='+CODE))).body.wishlist.map(item=>item.id),['espresso-machine','mug','kettle'],'the guest page follows the new order, hidden rows still excluded');
assert.deepEqual((await json(await call('/wishlist/admin',undefined,{auth:adminShell}))).body.items.map(item=>item.id),['espresso-machine','mug','kettle','secret'],'the dashboard follows the new order too');
// Partial or invented orders are refused rather than silently half-applied.
assert.equal((await call('/wishlist/admin/reorder',{order:['kettle','mug']},{auth:adminShell})).status,409,'a short order is refused');
assert.equal((await call('/wishlist/admin/reorder',{order:['kettle','mug','secret','espresso-machine','ghost']},{auth:adminShell})).status,409,'an unknown id is refused');
assert.equal((await call('/wishlist/admin/reorder',{order:['kettle','kettle','mug','secret']},{auth:adminShell})).status,400,'a duplicate id is refused');
assert.equal((await call('/wishlist/admin/reorder',{order:['kettle','mug','secret','espresso-machine']})).status,401,'reordering needs credentials');
assert.deepEqual(sqlite.prepare('SELECT id FROM wishlist_items ORDER BY sort, name').all().map(row=>row.id),['espresso-machine','mug','kettle','secret'],'a refused reorder changes nothing');

assert.equal((await call('/wishlist/admin/remove',{id:'secret'})).status,401,'editing needs credentials');
await call('/wishlist/admin/remove',{id:'secret'},{auth:adminShell});
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM wishlist_items WHERE id='secret'").get().n,0);

// Gift pictures: the Worker keeps its own copy so a guest never loads a shop
// CDN, and only resized bytes the dashboard sends are served back.
const objects=new Map();
env.PHOTOS={
  async put(key,data,options={}){objects.set(key,{data,type:options?.httpMetadata?.contentType||''});},
  async get(key){const hit=objects.get(key);return hit?{body:hit.data}:null;},
  async delete(key){objects.delete(key);}
};
const rawCall=(path,bytes,headers={})=>worker.fetch(new Request('https://edge.test'+path,{
  method:'POST',headers,body:bytes
}),env);
const webp=new Uint8Array([82,73,70,70,1,2,3,4]);

assert.equal((await call('/wishlist/image/kettle')).status,404,'a gift without a copy has no image to serve');
assert.equal((await rawCall('/wishlist/admin/image?id=kettle',webp,{'Content-Type':'image/webp'})).status,401,'storing a picture needs credentials');
assert.equal((await rawCall('/wishlist/admin/image?id=kettle',webp,{Authorization:adminShell,'Content-Type':'text/plain'})).status,415,'a non-image upload is refused');
assert.equal((await rawCall('/wishlist/admin/image?id=ghost',webp,{Authorization:adminShell,'Content-Type':'image/webp'})).status,404,'a copy needs a gift');
// The couple pastes the shop link first; the copy is made from it afterwards.
await call('/wishlist/admin/save',{id:'kettle',name:'Kettle',image:'https://shop.example/kettle'},{auth:adminShell});

const stored=await json(await rawCall('/wishlist/admin/image?id=kettle',webp,{Authorization:adminShell,'Content-Type':'image/webp','X-Image-Width':'900','X-Image-Height':'600','X-Image-Source':'https://shop.example/kettle'}));
assert.equal(stored.status,200);
let image=await call('/wishlist/image/kettle');
assert.equal(image.status,200);
assert.equal(image.headers.get('Content-Type'),'image/webp','the served type is the stored one, not a guess');
assert.equal(image.headers.get('Cache-Control'),'public, max-age=31536000, immutable','our copy can be cached hard');
assert.equal(image.headers.get('Access-Control-Allow-Origin'),'*','the guest page can load it cross-origin');
assert.deepEqual(new Uint8Array(await image.arrayBuffer()),webp);

// The guest page is told to use the copy, and keeps the original URL when one
// does not exist yet, so the list never shows a hole.
let guestView=await json(await call('/invite?code='+CODE));
assert.match(guestView.body.wishlist.find(item=>item.id==='kettle').imagePath,/^\/wishlist\/image\/kettle\?v=\d+$/,'the guest page is told to use our copy, with a version that moves when the picture changes');
assert.equal(guestView.body.wishlist.find(item=>item.id==='mug').imagePath,'','a gift without a copy sends the page back to its original link');
let adminView=await json(await call('/wishlist/admin',undefined,{auth:adminShell}));
const kettleRow=adminView.body.items.find(item=>item.id==='kettle');
assert.equal(kettleRow.hasImage,true);
assert.equal(kettleRow.imageBytes,webp.byteLength);
assert.match(kettleRow.imagePath,/^\/wishlist\/image\/kettle\?v=\d+$/);

// Saving the same link keeps the copy; saving a different one drops it, because
// the old picture belongs to the old URL and would otherwise linger on the page.
await call('/wishlist/admin/save',{id:'kettle',name:'Kettle',image:'https://shop.example/kettle'},{auth:adminShell});
assert.equal((await call('/wishlist/image/kettle')).status,200,'an unchanged link keeps its copy');
const savedNewLink=await json(await call('/wishlist/admin/save',{id:'kettle',name:'Kettle',image:'https://shop.example/kettle-v2'},{auth:adminShell}));
assert.equal(savedNewLink.body.hasImage,false);
assert.equal((await call('/wishlist/image/kettle')).status,404,'a new link drops the old picture');
assert.equal(objects.size,0,'and removes the stored object');

// The dashboard asks the Worker for the original bytes, then resizes in a
// canvas; a browser fetch of the shop would fail on CORS.
assert.equal((await call('/wishlist/admin/image-source?id=kettle')).status,401,'the download route needs credentials');
assert.equal((await call('/wishlist/admin/image-source?id=mug',undefined,{auth:adminShell})).status,400,'a gift without an image link has nothing to download');

const realFetch=globalThis.fetch;
let upstream=null;
globalThis.fetch=async url=>{ if(!upstream) throw new Error('unexpected fetch'); return upstream(url); };
try {
  const png=new Uint8Array([137,80,78,71]);
  upstream=async()=>new Response(png,{headers:{'Content-Type':'image/png'}});
  let source=await call('/wishlist/admin/image-source?id=kettle',undefined,{auth:adminShell});
  assert.equal(source.status,200);
  assert.equal(source.headers.get('Content-Type'),'image/png');
  assert.deepEqual(new Uint8Array(await source.arrayBuffer()),png);

  // A shop that answers with an HTML error page must not be stored as an image.
  upstream=async()=>new Response('<html>nope</html>',{headers:{'Content-Type':'text/html'}});
  let bad=await json(await call('/wishlist/admin/image-source?id=kettle',undefined,{auth:adminShell}));
  assert.equal(bad.status,415);
  assert.match(bad.body.error,/not an image/);

  // An oversized original is refused before it reaches memory-heavy work.
  upstream=async()=>new Response(new Uint8Array(9*1024*1024),{headers:{'Content-Type':'image/jpeg'}});
  assert.equal((await call('/wishlist/admin/image-source?id=kettle',undefined,{auth:adminShell})).status,413,'a 9 MB original is too big');

  upstream=async()=>{throw Object.assign(new Error('boom'),{name:'TypeError'});};
  assert.equal((await call('/wishlist/admin/image-source?id=kettle',undefined,{auth:adminShell})).status,502,'a dead shop link fails cleanly');

  // The fallback copy route stores the original bytes when the browser cannot
  // decode the format.
  upstream=async()=>new Response(png,{headers:{'Content-Type':'image/png'}});
  const fallback=await json(await call('/wishlist/admin/fetch-image',{id:'kettle',url:'https://shop.example/kettle-v2'},{auth:adminShell}));
  assert.equal(fallback.status,200);
  image=await call('/wishlist/image/kettle');
  assert.equal(image.headers.get('Content-Type'),'image/png');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()),png);
} finally { globalThis.fetch=realFetch; }

// Private and non-HTTPS addresses are refused, so a pasted link cannot probe
// the local network.
const ssrfGuards=['http://127.0.0.1/x.png','https://10.0.0.5/x.png','https://192.168.1.2/x.png','https://localhost/x.png','https://169.254.169.254/latest/meta-data'];
for(const url of ssrfGuards) {
  const blocked=await json(await call('/wishlist/admin/fetch-image',{id:'kettle',url},{auth:adminShell}));
  assert.equal(blocked.status,400,`${url} must be refused`);
}

// Removing a gift takes its picture with it.
await call('/wishlist/admin/remove',{id:'kettle'},{auth:adminShell});
assert.equal(objects.size,0,'removing a gift deletes its stored picture');
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM wishlist_images WHERE item_id='kettle'").get().n,0);

// A sheet sync that moves a row's picture leaves the old copy behind; the guest
// page must fall back to the sheet's new link instead of our stale photo.
await call('/wishlist/admin/save',{id:'mug',name:'Mug',image:'https://shop.example/mug-old.png'},{auth:adminShell});
await call('/wishlist/admin/fetch-image',{id:'mug',url:'https://shop.example/mug-old.png'},{auth:adminShell,});
sqlite.prepare("UPDATE wishlist_items SET image='https://shop.example/mug-new.png' WHERE id='mug'").run();
assert.equal((await call('/wishlist/image/mug')).status,404,'a copy that no longer matches the link is not served');
guestView=await json(await call('/invite?code='+CODE));
assert.equal(guestView.body.wishlist.find(item=>item.id==='mug').imagePath,'','and the page is sent back to the link');

// A later sync sweeps the orphaned copy out of the bucket and the table.
const prune=await json(await call('/sync',{version:12,guests,gifts:[],wishlist:sheetWishlist},{auth:syncAuth}));
assert.equal(prune.status,200);
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM wishlist_images WHERE item_id='mug'").get().n,0,'an orphaned copy is removed');
assert.equal(objects.size,0,'and its object is deleted');

// Handing it back to the sheet restores the mirrored copy on the next sync,
// so the switch is reversible.
const handBack=await json(await call('/wishlist/admin/source',{source:'sheet'},{auth:adminShell}));
assert.equal(handBack.body.source,'sheet');
const backToSheet=await json(await call('/sync',{version:13,guests,gifts:[],wishlist:sheetWishlist},{auth:syncAuth}));
assert.equal(backToSheet.body.wishlist,'sheet');
assert.deepEqual(sqlite.prepare('SELECT id FROM wishlist_items ORDER BY sort, name').all().map(row=>row.id),['kettle','mug','secret'],'the sheet copy replaces the dashboard list');

// An empty local list cannot be taken over: that would blank the guest page.
sqlite.prepare('DELETE FROM wishlist_items').run();
const emptyTakeOver=await json(await call('/wishlist/admin/source',{source:'edge'},{auth:adminShell}));
assert.equal(emptyTakeOver.status,409,'taking over an empty list is refused');

console.log('Wishlist checks passed: sheet mirror, validated snapshot items, one-click takeover, edge claims and releases, idempotent retries, lost races, admin editing, sync safety after takeover, and a reversible hand-back.');
sqlite.close();
