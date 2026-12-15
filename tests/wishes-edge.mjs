// Words of Love on D1: while the sheet owns the guestbook every sync mirrors
// the Wishes tab; one authenticated call swaps the owner; after that a wish is
// one upsert keyed by the guest's code hash, moderation happens here, and the
// sheet's next sync no longer overwrites it.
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
      const results=[];
      try{
        for(const {sql,args} of statements){
          const result=sqlite.prepare(sql).run(...args);
          results.push({success:true,meta:{changes:Number(result.changes)}});
        }
        sqlite.exec('COMMIT');
      }
      catch(error){sqlite.exec('ROLLBACK'); throw error;}
      return results;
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
const sheetWishes=[
  {codeHash:hash,name:'Guest & Family',message:'Wishing you both the best',submittedAt:'2026-12-09T10:00:00.000Z',hidden:false},
  {codeHash:otherHash,name:'Other Guest',message:'A hidden note',submittedAt:'2026-12-08T10:00:00.000Z',hidden:true}
];
const push=(wishes)=>({version:Math.floor(Date.now()/1000),guests,gifts:[],wishlist:[],...(wishes===undefined?{}:{wishes})});

// A row without a usable hash, name or message is skipped, not fatal.
const sanitised=validateSnapshot({...push([{codeHash:'nope',name:'X',message:'Y'},{codeHash:hash,name:'',message:'Y'}])});
assert.deepEqual(sanitised.wishes,[],'unusable sheet rows are skipped');

// 1. Before the takeover every sync mirrors the Wishes tab.
let synced=await json(await call('/sync',push(sheetWishes),{auth:syncAuth}));
assert.equal(synced.status,200);
assert.equal(synced.body.wishes,'sheet','a first sync keeps the sheet as the guestbook owner');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishes').get().n,2,'the mirror keeps hidden rows too');
assert.equal(sqlite.prepare('SELECT hidden FROM wishes WHERE code_hash=?').get(hash).hidden,0);

// The guest feed hides moderated rows, and before the takeover the Worker
// refuses to serve or accept wishes so the page keeps using Apps Script.
let feed=await json(await call('/wishes?code='+CODE));
assert.equal(feed.status,409,'the feed stays with the sheet until the takeover');
const early=await json(await call('/wishes',{code:CODE,message:'Too soon'}));
assert.equal(early.status,409,'writes stay with the sheet until the takeover');
let invite=await json(await call('/invite?code='+CODE));
assert.equal(invite.body.wishesSource,'sheet');

// The dashboard refuses to moderate a guestbook the sheet still owns.
assert.equal((await call('/wishes/admin/moderate',{id:hash,action:'hide'},{auth:adminShell})).status,409,'moderation is refused while the sheet owns the guestbook');
assert.equal((await call('/wishes/admin/source',{source:'edge'})).status,401,'the takeover needs admin credentials');

// A spreadsheet that predates this part sends no `wishes` at all; that must
// never read as "the couple deleted every wish".
await call('/sync',push(undefined),{auth:syncAuth});
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishes').get().n,2,'a push without wishes leaves the mirror alone');

// 2. Takeover.
assert.equal((await call('/wishes/admin/source',{source:'edge'},{auth:adminShell})).status,200);
assert.equal(sqlite.prepare('SELECT source FROM wishes_config WHERE id=1').get().source,'edge');

feed=await json(await call('/wishes?code='+CODE));
assert.equal(feed.status,200);
assert.deepEqual(feed.body.wishes.map(wish=>wish.message),['Wishing you both the best'],'the public feed hides moderated rows');

// 3. After the takeover a wish is one upsert keyed by the code hash.
let written=await json(await call('/wishes',{code:CODE,message:'  A first wish  '}));
assert.equal(written.status,200);
assert.equal(written.body.wish.message,'A first wish','the message is trimmed');
assert.equal(written.body.wish.name,'Guest & Family','the name comes from the invitation, not the request');
assert.deepEqual(written.body.wishes.map(wish=>wish.message),['A first wish'],'one wish per invitation: submitting replaces the guest’s earlier one');
const firstSubmitted=sqlite.prepare('SELECT submitted_at FROM wishes WHERE code_hash=?').get(hash).submitted_at;

// Editing keeps one row and the original submission time.
written=await json(await call('/wishes',{code:CODE,message:'An edited wish'}));
assert.equal(written.status,200);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishes WHERE code_hash=?').get(hash).n,1,'one wish per invitation');
assert.equal(sqlite.prepare('SELECT submitted_at FROM wishes WHERE code_hash=?').get(hash).submitted_at,firstSubmitted,'an edit keeps the first submission time');

// A revoked or unknown code cannot write.
assert.equal((await call('/wishes',{code:'UNKNOWN0001',message:'Hello'})).status,403);
assert.equal((await call('/wishes',{code:CODE,message:'   '})).status,400,'an empty wish is refused');

// 4. Moderation is local once the edge owns the guestbook.
const admin=await json(await call('/wishes/admin',undefined,{auth:adminShell}));
assert.equal(admin.body.source,'edge');
assert.equal(admin.body.total,2,'the dashboard sees hidden wishes too');
assert.ok(admin.body.items.every(item=>item.id.length===64),'each row carries a stable id');
let hidden=await json(await call('/wishes/admin/moderate',{id:hash,action:'hide'},{auth:adminShell}));
assert.equal(hidden.status,200);
feed=await json(await call('/wishes?code='+CODE));
assert.deepEqual(feed.body.wishes,[],'a hidden wish leaves the public feed');
invite=await json(await call('/invite?code='+CODE));
assert.equal(invite.body.wish.message,'An edited wish','its author still sees and can edit their wish');

// Editing a hidden wish must not make it public again.
written=await json(await call('/wishes',{code:CODE,message:'Still private'}));
assert.equal(written.status,200);
assert.equal(sqlite.prepare('SELECT hidden FROM wishes WHERE code_hash=?').get(hash).hidden,1,'editing keeps the moderation flag');
// Showing it puts it back.
await call('/wishes/admin/moderate',{id:hash,action:'show'},{auth:adminShell});
feed=await json(await call('/wishes?code='+CODE));
assert.deepEqual(feed.body.wishes.map(wish=>wish.message),['Still private']);

// 5. Paging.
const page=await json(await call('/wishes/admin?limit=1&offset=0',undefined,{auth:adminShell}));
assert.equal(page.body.items.length,1);
assert.equal(page.body.total,2);
const next=await json(await call('/wishes/admin?limit=1&offset=1',undefined,{auth:adminShell}));
assert.notEqual(next.body.items[0].id,page.body.items[0].id,'the second page is a different row');

// The guest feed is paged: ten by default, and the total says what is left.
const insert=sqlite.prepare('INSERT INTO wishes(code_hash,name,message,submitted_at,updated_at,hidden) VALUES(?,?,?,?,?,0)');
for(let i=0;i<60;i+=1) {
  insert.run(String(i).padStart(64,'a'),'Guest '+i,'Message '+i,Date.now()+i,Date.now());
}
const feedPage=await json(await call('/wishes?code='+CODE));
assert.equal(feedPage.body.wishes.length,10,'the guest feed returns one page');
assert.equal(feedPage.body.total,61,'the total counts every visible wish');
assert.equal(feedPage.body.hasMore,true);
const feedNext=await json(await call('/wishes?code='+CODE+'&limit=10&offset=60'));
assert.equal(feedNext.body.wishes.length,1);
assert.equal(feedNext.body.hasMore,false);
assert.ok(!feedNext.body.wishes.some(wish=>wish.message==='A hidden note'),'hidden rows never reach the feed, page two included');
assert.equal((await json(await call('/wishes?code='+CODE+'&limit=999'))).body.wishes.length,50,'the page size is capped at fifty');

// 6. A sync after the takeover must not overwrite the edge guestbook.
await call('/sync',{...push(sheetWishes),version:Math.floor(Date.now()/1000)+5},{auth:syncAuth});
assert.equal(sqlite.prepare('SELECT message FROM wishes WHERE code_hash=?').get(hash).message,'Still private','the sheet no longer writes the guestbook');

// 7. Removing deletes the row from both the feed and the dashboard.
await call('/wishes/admin/moderate',{id:otherHash,action:'remove'},{auth:adminShell});
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishes WHERE code_hash=?').get(otherHash).n,0);

// 8. Handing it back restores the sheet's rows on the next sync.
assert.equal((await call('/wishes/admin/source',{source:'sheet'},{auth:adminShell})).status,200);
await call('/sync',{...push(sheetWishes),version:Math.floor(Date.now()/1000)+10},{auth:syncAuth});
assert.equal(sqlite.prepare('SELECT message FROM wishes WHERE code_hash=?').get(hash).message,'Wishing you both the best','a hand-back puts the sheet rows back');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishes').get().n,2,'rows the dashboard added are not carried over');

// An unchanged push after the hand-back writes nothing: the digest skips it.
const before=sqlite.prepare('SELECT updated_at FROM wishes WHERE code_hash=?').get(hash).updated_at;
await call('/sync',{...push(sheetWishes),version:Math.floor(Date.now()/1000)+20},{auth:syncAuth});
assert.equal(sqlite.prepare('SELECT updated_at FROM wishes WHERE code_hash=?').get(hash).updated_at,before,'an unchanged guestbook costs no writes');

console.log('wishes-edge: ok (mirror, takeover, one-per-invitation, moderation, paging, hand-back, digest)');
