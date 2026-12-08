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

// Handing it back to the sheet restores the mirrored copy on the next sync,
// so the switch is reversible.
const handBack=await json(await call('/wishlist/admin/source',{source:'sheet'},{auth:adminShell}));
assert.equal(handBack.body.source,'sheet');
const backToSheet=await json(await call('/sync',{version:12,guests,gifts:[],wishlist:sheetWishlist},{auth:syncAuth}));
assert.equal(backToSheet.body.wishlist,'sheet');
assert.deepEqual(sqlite.prepare('SELECT id FROM wishlist_items ORDER BY sort, name').all().map(row=>row.id),['kettle','mug','secret'],'the sheet copy replaces the dashboard list');

// An empty local list cannot be taken over: that would blank the guest page.
sqlite.prepare('DELETE FROM wishlist_items').run();
const emptyTakeOver=await json(await call('/wishlist/admin/source',{source:'edge'},{auth:adminShell}));
assert.equal(emptyTakeOver.status,409,'taking over an empty list is refused');

console.log('Wishlist checks passed: sheet mirror, validated snapshot items, one-click takeover, edge claims and releases, idempotent retries, lost races, admin editing, sync safety after takeover, and a reversible hand-back.');
sqlite.close();
