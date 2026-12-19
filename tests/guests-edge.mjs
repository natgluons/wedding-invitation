// The guest list on D1: while the sheet owns it every sync mirrors the Guests
// and RSVP tabs; one authenticated call makes D1 the list; after that the
// dashboard adds and edits guests, the invitation page writes its RSVP here, and
// the sheet's next push no longer overwrites either. A hand-back restores the
// sheet, and an empty tab can never wipe the whitelist.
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

// RSVP_ENDPOINT is deliberately absent: every answer below has to come from D1,
// not from the Apps Script proxy.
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
  {codeHash:hash,name:'Guest & Family',maxGuests:2,cameraExposures:24,revoked:false,
    code:CODE,category:'Nat',lang:'en',likelyNot:0,definitelyNot:0,holyMat:true,shared:true},
  {codeHash:otherHash,name:'Other Guest',maxGuests:3,cameraExposures:0,revoked:false,
    code:OTHER,category:'Richard',lang:'id',likelyNot:1,definitelyNot:0,holyMat:false,shared:false}
];
const answers=[
  {codeHash:hash,name:'Guest & Family',attendance:'attending',guests:2,events:'both',
    message:'See you there',submittedAt:'2026-12-10T10:00:00.000Z'}
];
let version=1000;
const push=(over={})=>({version:version++,guests,gifts:[],wishlist:[],rsvp:answers,...over});

// A sheet that predates the extra columns still validates: the planning fields
// are optional, and `rsvp` may be absent without erasing the mirrored answers.
const legacy=validateSnapshot(push({guests:[{codeHash:hash,name:'Guest',maxGuests:2,revoked:false}],rsvp:undefined}));
assert.equal(legacy.rsvpSent,false);
assert.equal(legacy.guests[0].code,'');
assert.equal(legacy.guests[0].lang,'en');

// 1. Before the takeover every sync mirrors the list, the planning columns and
// the answers already collected in the sheet.
let synced=await json(await call('/sync',push(),{auth:syncAuth}));
assert.equal(synced.status,200);
assert.equal(synced.body.guests,'sheet','a first sync keeps the sheet as the list owner');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,2);
assert.equal(sqlite.prepare('SELECT code FROM guest_details WHERE code_hash=?').get(hash).code,CODE);
assert.equal(sqlite.prepare('SELECT category,lang,holy_mat,shared FROM guest_details WHERE code_hash=?').get(otherHash).category,'Richard');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM rsvp_responses').get().n,1,'the sheet answers are mirrored');

// 2. The dashboard reads the copy, but every edit is refused while the sheet
// owns the list; the RSVP write is refused for the same reason.
const list=await json(await call('/guests/admin?limit=10',undefined,{auth:adminShell}));
assert.equal(list.status,200);
assert.equal(list.body.source,'sheet');
assert.equal(list.body.total,2);
const listed=list.body.guests.find(guest=>guest.codeHash===hash);
assert.equal(listed.code,CODE);
assert.equal(listed.category,'Nat');
assert.equal(listed.rsvp.attendance,'attending');
assert.equal(listed.rsvp.guests,2);
assert.deepEqual(list.body.summary.total,{invitations:2,people:5,likelyNot:1,definitelyNot:0,possible:5,minusLikely:4,
  shared:1,responses:1,attending:2,respondedMax:2,respondedExpected:2});
const natInitial=list.body.summary.categories.find(row=>row.category==='Nat');
const richardInitial=list.body.summary.categories.find(row=>row.category==='Richard');
assert.equal(natInitial.responses,1,'a side counts the invitations that answered');
assert.equal(natInitial.attending,2);
assert.equal(natInitial.shared,1);
assert.equal(natInitial.respondedMax,2);
assert.equal(natInitial.respondedExpected,2,'expected seats come from the answered invitation');
assert.equal(richardInitial.responses,0);
assert.equal(richardInitial.attending,0);
assert.equal(list.body.summary.rsvp.attending,2);
assert.equal(list.body.summary.rsvp.reception,2);
assert.equal(list.body.summary.rsvp.holyMat,2);

let refused=await json(await call('/guests/admin/save',{name:'Sheet Owns It'},{auth:adminShell}));
assert.equal(refused.status,409);
const early=await json(await call('/rsvp',{code:CODE,requestId:'request-11111111',attendance:'attending',guests:1,events:'both'}));
assert.equal(early.status,409,'an RSVP cannot bypass the sheet');

// 3. A takeover without the invitation codes would leave the couple unable to
// send a link, so it is refused until a sync has brought them.
sqlite.prepare('DELETE FROM guest_details').run();
refused=await json(await call('/guests/admin/source',{source:'edge'},{auth:adminShell}));
assert.equal(refused.status,409);
// A spreadsheet that predates the code column syncs, but still cannot be taken
// over; the next push that carries the codes can.
synced=await json(await call('/sync',push({guests:guests.map(guest=>({...guest,code:''}))}),{auth:syncAuth}));
assert.equal(synced.status,200);
refused=await json(await call('/guests/admin/source',{source:'edge'},{auth:adminShell}));
assert.equal(refused.status,409);
synced=await json(await call('/sync',push(),{auth:syncAuth}));
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guest_details').get().n,2);

// 4. One click makes D1 the list.
const takeover=await json(await call('/guests/admin/source',{source:'edge'},{auth:adminShell}));
assert.equal(takeover.status,200);
assert.equal(takeover.body.source,'edge');

// The page learns where the answers live from the same call it already makes,
// and the saved answer travels with it, so no extra round trip is needed.
const invite=await json(await call('/invite?code='+CODE));
assert.equal(invite.status,200);
assert.equal(invite.body.guestsSource,'edge');
assert.equal(invite.body.rsvpSource,'edge');
assert.equal(invite.body.response.attendance,'attending');
assert.equal(invite.body.response.submittedAt,'2026-12-10T10:00:00.000Z');

// An older cached page asks the proxy instead. With no RSVP_ENDPOINT set, a
// forwarded call would answer 503; a local answer proves the sheet is gone.
const local=await json(await call('/rsvp?action=guest&code='+CODE));
assert.equal(local.status,200);
assert.equal(local.body.response.attendance,'attending');
assert.equal(local.body.rsvpSource,'edge');

// 5. RSVP writes: idempotent on the same request, an edit on a new one, and the
// camera quota follows the party size.
const wrote=await json(await call('/rsvp',{code:CODE,requestId:'request-11111111',attendance:'attending',guests:2,events:'both',message:'Cannot wait'}));
assert.equal(wrote.status,200);
assert.equal(wrote.body.updated,true,'the answer mirrored from the sheet is replaced, not duplicated');
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM rsvp_responses WHERE code_hash=?').get(hash).n,1);
assert.equal(sqlite.prepare('SELECT camera_exposures FROM guests WHERE code_hash=?').get(hash).camera_exposures,24);
const retried=await json(await call('/rsvp',{code:CODE,requestId:'request-11111111',attendance:'attending',guests:1,events:'reception'}));
assert.equal(retried.status,200);
assert.equal(retried.body.recovered,true,'a retried submit reads the first answer back');
assert.equal(sqlite.prepare('SELECT guests FROM rsvp_responses WHERE code_hash=?').get(hash).guests,2,'and does not write a second one');
const changed=await json(await call('/rsvp',{code:CODE,requestId:'request-22222222',attendance:'attending',guests:1,events:'reception',message:'One of us'}));
assert.equal(changed.status,200);
assert.equal(changed.body.updated,true);
assert.equal(sqlite.prepare('SELECT events FROM rsvp_responses WHERE code_hash=?').get(hash).events,'reception');
assert.equal(sqlite.prepare('SELECT camera_exposures FROM guests WHERE code_hash=?').get(hash).camera_exposures,12);
const declined=await json(await call('/rsvp',{code:CODE,requestId:'request-33333333',attendance:'not-attending'}));
assert.equal(declined.status,200);
assert.equal(sqlite.prepare('SELECT attendance,guests,events FROM rsvp_responses WHERE code_hash=?').get(hash).guests,0);
assert.equal(sqlite.prepare('SELECT camera_exposures FROM guests WHERE code_hash=?').get(hash).camera_exposures,0);
const tooMany=await json(await call('/rsvp',{code:CODE,requestId:'request-44444444',attendance:'attending',guests:3,events:'both'}));
assert.equal(tooMany.status,400,'the party cannot exceed the invitation');
const noEvents=await json(await call('/rsvp',{code:CODE,requestId:'request-55555555',attendance:'attending',guests:1}));
assert.equal(noEvents.status,400);
const unknown=await json(await call('/rsvp',{code:'NOTAREALCODE',requestId:'request-66666666',attendance:'attending',guests:1,events:'both'}));
assert.equal(unknown.status,403);
const receipt=await json(await call('/rsvp?action=receipt&code='+CODE+'&requestId=request-33333333'));
assert.equal(receipt.body.ok,true,'a lost response is recovered from the stored answer');
const pending=await json(await call('/rsvp?action=receipt&code='+CODE+'&requestId=request-99999999'));
assert.equal(pending.body.pending,true);

// 6. The dashboard adds a guest, gets a usable code, then revokes and removes it.
const added=await json(await call('/guests/admin/save',{name:'Brand New',maxGuests:4,category:'Lili',lang:'id',holyMat:true,likelyNot:1},{auth:adminShell}));
assert.equal(added.status,200);
assert.match(added.body.code,/^[A-Z0-9]{10}$/);
const newCode=added.body.code, newHash=added.body.codeHash;
const newInvite=await json(await call('/invite?code='+newCode));
assert.equal(newInvite.status,200,'a guest added in the dashboard has a working link');
assert.equal(newInvite.body.response,null);
const newRsvp=await json(await call('/rsvp',{code:newCode,requestId:'request-77777777',attendance:'attending',guests:4,events:'holy-matrimony'}));
assert.equal(newRsvp.status,200);
assert.equal(sqlite.prepare('SELECT camera_exposures FROM guests WHERE code_hash=?').get(newHash).camera_exposures,48);

// Shrinking the allowance tightens the quota the answer already earned.
const shrunk=await json(await call('/guests/admin/save',{codeHash:newHash,name:'Brand New',maxGuests:2,category:'Lili',lang:'id'},{auth:adminShell}));
assert.equal(shrunk.status,200);
assert.equal(sqlite.prepare('SELECT max_guests,camera_exposures FROM guests WHERE code_hash=?').get(newHash).camera_exposures,24);
assert.equal(sqlite.prepare('SELECT code FROM guest_details WHERE code_hash=?').get(newHash).code,newCode,'the code survives an edit');

const revoked=await json(await call('/guests/admin/save',{codeHash:newHash,name:'Brand New',maxGuests:2,revoked:true},{auth:adminShell}));
assert.equal(revoked.status,200);
assert.equal((await call('/invite?code='+newCode)).status,403);
const activeRoster=await json(await call('/guests/admin?limit=10',undefined,{auth:adminShell}));
assert.equal(activeRoster.body.total,2,'a revoked row stays out of the default roster');
assert.equal(activeRoster.body.guests.some(guest=>guest.revoked),false);
const revokedRoster=await json(await call('/guests/admin?limit=10&status=revoked',undefined,{auth:adminShell}));
assert.equal(revokedRoster.body.total,1,'the Revoked filter still reaches it');
assert.equal(revokedRoster.body.guests[0].codeHash,newHash);
const removedGuest=await json(await call('/guests/admin/remove',{codeHash:newHash},{auth:adminShell}));
assert.equal(removedGuest.status,200);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guest_details WHERE code_hash=?').get(newHash).n,0);
assert.equal((await call('/invite?code='+newCode)).status,403);

// 7. The summary counts what the sheet's own tabs counted.
const summary=await json(await call('/guests/admin?limit=10',undefined,{auth:adminShell}));
assert.equal(summary.body.summary.categories.length,2);
assert.equal(summary.body.summary.total.invitations,2);
assert.equal(summary.body.summary.total.people,5);
assert.equal(summary.body.summary.rsvp.responses,1);
assert.equal(summary.body.summary.rsvp.declined,1);
assert.equal(summary.body.summary.rsvp.awaiting,1,'the guest who never answered is still counted as waiting');
const natDeclined=summary.body.summary.categories.find(row=>row.category==='Nat');
assert.equal(natDeclined.responses,1);
assert.equal(natDeclined.attending,0,'a decline adds no attending guests');
assert.equal(natDeclined.respondedMax,2,'but the answered invitation still counts in its rates');
assert.equal(natDeclined.respondedExpected,2);
assert.equal(summary.body.summary.total.responses,1);
assert.equal(summary.body.summary.total.attending,0);
assert.equal(summary.body.summary.total.respondedMax,2);
assert.equal(summary.body.summary.total.respondedExpected,2);

// 8. A sync after the takeover must not put the sheet's rows back, not even a
// renamed guest or a deleted answer.
const stale=push({guests:[...guests,{codeHash:newHash,name:'Ghost',maxGuests:1,revoked:false}]});
const afterTakeover=await json(await call('/sync',stale,{auth:syncAuth}));
assert.equal(afterTakeover.status,200);
assert.equal(afterTakeover.body.applied.guests,false);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,2,'the sheet cannot re-add a guest D1 removed');
assert.equal(sqlite.prepare('SELECT name FROM guests WHERE code_hash=?').get(otherHash).name,'Other Guest');

// 9. Handing it back restores the sheet, and the sheet's next push wins again.
const handBack=await json(await call('/guests/admin/source',{source:'sheet'},{auth:adminShell}));
assert.equal(handBack.status,200);
const restored=await json(await call('/sync',push({rsvp:[]}),{auth:syncAuth}));
assert.equal(restored.body.applied.guests,true);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM rsvp_responses').get().n,0,'the sheet owns the answers again');

// 10. An empty Guests tab (deleted, or restored from an old copy) must never
// erase the whitelist.
const emptied=await json(await call('/sync',push({guests:[],rsvp:[]}),{auth:syncAuth}));
assert.equal(emptied.status,200);
assert.equal(emptied.body.guestsKept,true);
assert.equal(emptied.body.applied.guests,false);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,2);

console.log('guests-edge: ok (mirror, takeover, dashboard edits, RSVP write/edit/idempotency, quota, summary, hand-back, empty guard)');
sqlite.close();
