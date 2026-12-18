// Checks what one /sync costs. The sheet pushes a snapshot every couple of
// minutes whether or not anything changed, so an unchanged push must not touch
// the guest table at all — D1 bills per row read and per row written.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../validation-worker/src.mjs';

const sqlite=new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../validation-worker/schema.sql',import.meta.url),'utf8'));

const counter={rows:0,statements:[]};
const note=(sql,changes)=>{
  counter.rows+=changes;
  counter.statements.push(String(sql).split('\n')[0].trim().slice(0,60));
};
const wrap=(sql,args=[])=>({
  sql,args,
  bind(...values){return wrap(sql,values)},
  async first(){return sqlite.prepare(sql).get(...args)||null},
  async all(){return {results:sqlite.prepare(sql).all(...args)}},
  async run(){
    const result=sqlite.prepare(sql).run(...args);
    const changes=Number(result.changes);
    note(sql,changes);
    return {success:true,meta:{changes}};
  }
});
const env={
  SYNC_SECRET:'sync-secret',
  MAX_SYNC_AGE_SECONDS:'900',
  DB:{
    prepare:sql=>wrap(sql),
    async batch(statements){
      sqlite.exec('BEGIN');
      const results=[];
      try {
        for(const {sql,args} of statements) {
          const result=sqlite.prepare(sql).run(...args);
          const changes=Number(result.changes);
          note(sql,changes);
          results.push({success:true,meta:{changes}});
        }
        sqlite.exec('COMMIT');
      } catch(error) { sqlite.exec('ROLLBACK'); throw error; }
      return results;
    }
  }
};

const guests=Array.from({length:50},(_,index)=>({
  codeHash:String(index).padStart(64,'0'),
  name:`Guest ${index}`,
  maxGuests:2,
  cameraExposures:0,
  revoked:false
}));
const wishlist=[
  {id:'kettle',name:'Kettle',price:'Rp 1',link:'',image:'',description:'',claimed:false,claimedByHash:'',hidden:false},
  {id:'mug',name:'Mug',price:'',link:'',image:'',description:'',claimed:false,claimedByHash:'',hidden:false}
];
const camera={openAt:'2027-01-17T06:00:00.000Z',revealAt:'2027-01-17T06:00:00.000Z',closeAt:'2027-01-17T15:00:00.000Z'};

const sync=(version,overrides={})=>worker.fetch(new Request('https://edge.test/sync',{
  method:'POST',
  headers:{'Content-Type':'application/json',Authorization:'Bearer sync-secret'},
  body:JSON.stringify({version,guests,camera,wishlist,gifts:[],...overrides})
}),env);

async function measure(version,overrides) {
  counter.rows=0;
  counter.statements=[];
  const response=await sync(version,overrides);
  const text=await response.text();
  assert.equal(response.status,200,text);
  return {writes:counter.rows,statements:counter.statements.slice(),body:JSON.parse(text)};
}
// A statement that reads or writes the guest table. The digest statement also
// mentions a `guests` column, so match the table, not the word.
const touchesGuests=run=>run.statements.some(sql=>/FROM guests|INTO guests|UPDATE guests/.test(sql));

// The first snapshot has to create everything.
const first=await measure(1000);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,50);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishlist_items').get().n,2);
assert.ok(first.writes>50,`the first sync writes the whole list (wrote ${first.writes})`);
assert.ok(touchesGuests(first));

// A second, identical snapshot is what the every-couple-of-minutes timer sends.
// It must not read or write the guest table at all, only refresh liveness.
const unchanged=await measure(1001);
assert.equal(unchanged.writes,1,`an unchanged snapshot writes one row, got ${unchanged.writes}`);
assert.equal(unchanged.statements.length,1,`and runs one statement, got ${unchanged.statements.length}: ${unchanged.statements.join(' | ')}`);
assert.equal(touchesGuests(unchanged),false,'an unchanged snapshot never touches the guest table');
assert.deepEqual(unchanged.body.applied,{guests:false,content:false,camera:false,statements:1});

// Editing one guest re-reads the list but writes one row.
const renamed=guests.map((g,index)=>index===7?{...g,name:'Guest Seven'}:g);
const oneEdit=await measure(1002,{guests:renamed});
assert.equal(touchesGuests(oneEdit),true,'a changed guest re-reads the list');
assert.equal(oneEdit.writes,3,`one changed guest costs its update, the digest and the liveness row, got ${oneEdit.writes}`);
assert.equal(sqlite.prepare("SELECT name FROM guests WHERE code_hash=?").get(String(7).padStart(64,'0')).name,'Guest Seven');

// The very next push is back to one row: the digest remembers what was applied.
const settled=await measure(1003,{guests:renamed});
assert.equal(settled.writes,1,`the snapshot after a change is free again, got ${settled.writes}`);

// A guest who is not in the sheet any more is deleted, and nobody else is
// rewritten. The planning row in guest_details goes with it.
const removed=renamed.filter((_,index)=>index!==3);
const oneDelete=await measure(1004,{guests:removed});
assert.equal(oneDelete.writes,4,`one dropped guest costs its two deletes, the digest and the liveness row, got ${oneDelete.writes}`);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,49);

// Camera times that did not move cost nothing.
const cameraEdit=await measure(1005,{guests:removed,camera:{...camera,closeAt:'2027-01-17T16:00:00.000Z'}});
assert.equal(cameraEdit.writes,3,`one changed camera time costs its update, the digest and the liveness row, got ${cameraEdit.writes}`);
assert.equal(sqlite.prepare('SELECT camera_close_at FROM camera_close WHERE id=1').get().camera_close_at,Date.parse('2027-01-17T16:00:00.000Z'));

// A changed gift writes its row, the content blob, the digest and liveness, and
// no other gift.
const wishlistEdit=await measure(1006,{guests:removed,camera:{...camera,closeAt:'2027-01-17T16:00:00.000Z'},wishlist:[
  {...wishlist[0],image:'https://shop.example/kettle.png'},wishlist[1]
]});
assert.equal(wishlistEdit.writes,4,`one changed gift costs four rows, got ${wishlistEdit.writes}`);
assert.equal(sqlite.prepare("SELECT image FROM wishlist_items WHERE id='kettle'").get().image,'https://shop.example/kettle.png');
assert.equal(sqlite.prepare("SELECT image FROM wishlist_items WHERE id='mug'").get().image,'');
assert.equal(touchesGuests(wishlistEdit),false,'a gift change does not re-read the guest list');

// Stale snapshots still cannot roll the mirror back.
const stale=await sync(1000);
assert.equal(stale.status,409);

console.log('Sync write checks passed: an unchanged snapshot writes one liveness row and never touches the guest table, a changed guest/camera/gift writes only its own rows, and stale snapshots are still refused.');
sqlite.close();
