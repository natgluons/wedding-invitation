// Checks how many rows one /sync actually writes. The sheet pushes a snapshot
// every two minutes whether or not anything changed, and D1 bills per row
// written, so an unchanged snapshot must cost no writes beyond its liveness row.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../validation-worker/src.mjs';

const sqlite=new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../validation-worker/schema.sql',import.meta.url),'utf8'));

const counter={rows:0};
const wrap=(sql,args=[])=>({
  sql,args,
  bind(...values){return wrap(sql,values)},
  async first(){return sqlite.prepare(sql).get(...args)||null},
  async all(){return {results:sqlite.prepare(sql).all(...args)}},
  async run(){
    const result=sqlite.prepare(sql).run(...args);
    const changes=Number(result.changes);
    counter.rows+=changes;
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
      try {
        for(const {sql,args} of statements) {
          const result=sqlite.prepare(sql).run(...args);
          counter.rows+=Number(result.changes);
        }
        sqlite.exec('COMMIT');
      } catch(error) { sqlite.exec('ROLLBACK'); throw error; }
      return statements.map(()=>({success:true}));
    }
  }
};

const CODE='SYNCTEST01';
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
  const before=counter.rows;
  const response=await sync(version,overrides);
  const text=await response.text();
  assert.equal(response.status,200,text);
  return counter.rows-before;
}

// The first snapshot has to create everything.
const first=await measure(1000);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,50);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM wishlist_items').get().n,2);
assert.ok(first>50,`the first sync writes the whole list (wrote ${first})`);

// A second, identical snapshot is what the every-two-minute timer sends.
const unchanged=await measure(1001);
assert.equal(unchanged,1,`an unchanged snapshot writes only the liveness row, got ${unchanged}`);

// Editing one guest writes one row, not the whole table.
const renamed=guests.map((g,index)=>index===7?{...g,name:'Guest Seven'}:g);
const oneEdit=await measure(1002,{guests:renamed});
assert.equal(oneEdit,2,`one changed guest costs one update plus the liveness row, got ${oneEdit}`);

// A guest who is not in the sheet any more is deleted, and nobody else is
// rewritten.
const removed=renamed.filter((_,index)=>index!==3);
const oneDelete=await measure(1003,{guests:removed});
assert.equal(oneDelete,2,`one dropped guest costs one delete plus the liveness row, got ${oneDelete}`);
assert.equal(sqlite.prepare('SELECT count(*) AS n FROM guests').get().n,49);

// Camera times that did not move cost nothing.
const cameraEdit=await measure(1004,{guests:removed,camera:{...camera,closeAt:'2027-01-17T16:00:00.000Z'}});
assert.equal(cameraEdit,2,`one changed camera time costs one update plus the liveness row, got ${cameraEdit}`);
assert.equal(sqlite.prepare('SELECT camera_close_at FROM camera_close WHERE id=1').get().camera_close_at,Date.parse('2027-01-17T16:00:00.000Z'));

// A changed gift writes its row and the content blob guests also read, but no
// other gift; an unchanged wishlist costs nothing.
const wishlistEdit=await measure(1005,{guests:removed,camera:{...camera,closeAt:'2027-01-17T16:00:00.000Z'},wishlist:[
  {...wishlist[0],image:'https://shop.example/kettle.png'},wishlist[1]
]});
assert.equal(wishlistEdit,3,`one changed gift costs its row, the content blob and the liveness row, got ${wishlistEdit}`);
assert.equal(sqlite.prepare("SELECT image FROM wishlist_items WHERE id='kettle'").get().image,'https://shop.example/kettle.png');
assert.equal(sqlite.prepare("SELECT image FROM wishlist_items WHERE id='mug'").get().image,'');

// Stale snapshots still cannot roll the mirror back.
const stale=await sync(1000);
assert.equal(stale.status,409);

console.log('Sync write checks passed: unchanged snapshots write one liveness row, a changed guest/camera/gift writes only that row, and stale snapshots are still refused.');
sqlite.close();
