import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {saveDirectDraft,getDirectDraft} from '../src/invoices.js';
import { openDatabase } from '../src/database.js';
import { createApp } from '../src/server.js';

async function fixture(work){
  const db=openDatabase(':memory:');
  const server=createApp(db).listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  const base='http://127.0.0.1:'+server.address().port;
  async function json(url,method='GET',body){
    const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
    return {status:response.status,value:await response.json()};
  }
  try{await work({db,base,json});}
  finally{await new Promise(r=>server.close(r));db.close();}
}
const booking={guest_name:'Synthetic Awaita',company_name:'',checkin:'2026-12-01',
  checkout:'2026-12-02',rooms_count:2,category:'Unassigned',meal_plan:'CP',nightly_rate:4500,amount_paid:4500};
test('proforma snapshot and numbering are idempotent, immutable after payment',()=>fixture(async ({db,json})=>{
  const b=await json('/api/bookings','POST',booking);assert.equal(b.status,201);
  const id=b.value.id;
  const first=await json('/api/bookings/'+id+'/proforma','POST');
  assert.equal(first.status,201);
  assert.match(first.value.number,/^GH-\d{4}-001$/);
  assert.equal(first.value.snapshot.total_paise,900000);
  assert.equal(first.value.snapshot.taxable_paise,857143);
  assert.equal(first.value.snapshot.gst_paise,42857);
  assert.equal(first.value.snapshot.paid_paise,450000);
  assert.equal(first.value.snapshot.due_paise,450000);
  const repeated=await json('/api/bookings/'+id+'/proforma','POST');
  assert.equal(repeated.status,200);
  assert.equal(repeated.value.id,first.value.id);
  assert.equal(db.prepare('SELECT last_number FROM invoice_sequence WHERE id=1').get().last_number,1);
  const added=await json('/api/bookings/'+id+'/payments','POST',{amount:500});
  assert.equal(added.status,201);
  const after=await json('/api/invoices/'+first.value.id);
  assert.equal(after.value.snapshot.paid_paise,450000);
  assert.equal((await json('/api/invoices')).value.length,1);
}));
test('proforma is a downloadable PDF and cancelled booking cannot create one',()=>fixture(async ({base,json})=>{
  const b=await json('/api/bookings','POST',booking);
  const inv=await json('/api/bookings/'+b.value.id+'/proforma','POST');
  const response=await fetch(base+'/api/invoices/'+inv.value.id+'/pdf');
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/application\/pdf/);
  const bytes=await response.arrayBuffer();
  assert.equal(new TextDecoder().decode(bytes.slice(0,5)),'%PDF-');
  assert.ok(bytes.byteLength>1000);
  const b2=await json('/api/bookings','POST',{...booking,checkin:'2026-12-03',checkout:'2026-12-04'});
  await json('/api/bookings/'+b2.value.id+'/status','PATCH',{status:'cancelled'});
  assert.equal((await json('/api/bookings/'+b2.value.id+'/proforma','POST')).status,400);
}));

test('standard proforma PDF fits on one A4 page including full unchanged terms',()=>fixture(async ({base,json})=>{
  const b=await json('/api/bookings','POST',{...booking,rooms_count:1,amount_paid:0,
    checkin:'2026-11-27',checkout:'2026-11-29',nightly_rate:4200});
  assert.equal(b.status,201);
  const inv=await json('/api/bookings/'+b.value.id+'/proforma','POST');
  assert.equal(inv.status,201);
  const response=await fetch(base+'/api/invoices/'+inv.value.id+'/pdf');
  assert.equal(response.status,200);
  const pdf=Buffer.from(await response.arrayBuffer()).toString('latin1');
  // PDFKit page dictionaries are uncompressed; do not count the /Pages tree.
  const count=(pdf.match(/\/Type\s*\/Page\b/g)||[]).length;
  assert.equal(count,1,'Ordinary proformas must print on one A4 page, including terms');
  assert.ok(pdf.includes('/MediaBox [0 0 595.28 841.89]')||pdf.includes('/MediaBox [0 0 595'), 'A4 dimensions preserved');
}));

test('direct PDF does not reserve inventory, collect an advance or use a booking invoice number',()=>fixture(async({base,db,json})=>{
  const endpoint='/api/invoices/direct/pdf';
  const input={guest_name:'Group',checkin:'2027-12-01',checkout:'2027-12-03',advance:'4500',
    lines:[{description:'Heritage CP',rate:'4500.50',nights:2,rooms:1}]};
  for(const change of [{checkout:input.checkin},{checkout:'2027-02-30'},{advance:'9001.01'},
    {advance:'-1'},{lines:[{...input.lines[0],nights:true}]},{lines:[{...input.lines[0],rooms:'1e0'}]},
    {lines:[]},{lines:[{...input.lines[0],nights:3}]}]){
    assert.equal((await json(endpoint,'POST',{...input,...change})).status,400);
  }
  for(let attempt=0;attempt<2;attempt++){
    const result=await fetch(base+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(input)});
    assert.equal(result.status,200);
    assert.match(result.headers.get('content-disposition'),/PF-\d{8}-[A-F0-9]{10}-proforma.pdf/);
    assert.equal(Buffer.from(await result.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
  }
  for(const table of ['bookings','payments','invoices'])
    assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
  assert.equal(db.prepare('SELECT last_number FROM invoice_sequence').get().last_number,0);
}));

test('invoice quantities use whole digits and respect the stay even when the total still matches',()=>fixture(async({db,json})=>{
  const b=await json('/api/bookings','POST',{...booking,rooms_count:1});
  assert.equal(b.status,201);
  const path='/api/bookings/'+b.value.id+'/proforma';
  const line={description:'Heritage CP',rooms:'1',nights:'1',rate:'4500.00'};
  for(const [change,error] of [
    [{rooms:true},/room quantity/],[{nights:[1]},/night quantity/],
    [{rooms:'0x1'},/room quantity/],[{nights:'1e0'},/night quantity/],
    [{rooms:2,rate:2250},/booked room count/],[{nights:2,rate:2250},/stay dates/]
  ]){
    const response=await json(path,'POST',{lines:[{...line,...change}]});
    assert.equal(response.status,400);
    assert.match(response.value.error,error);
  }
  assert.equal(db.prepare('SELECT last_number FROM invoice_sequence WHERE id=1').get().last_number,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,0);
  assert.equal((await json(path,'POST',{lines:[line]})).status,201);
}));

test('partial direct drafts can be reopened, completed or copied without posting anything',()=>fixture(async({db,json,base})=>{
  const url='/api/invoices/drafts';
  const first=await json(url,'POST',{body:{guest_name:' Group ',checkin:'2027-12-01',
    lines:[{rooms:'1',rate:''}],paid_paise:900000,booking_id:99}});
  assert.equal(first.status,201);
  const {id,version,body}=first.value;
  assert.equal(version,1);
  assert.deepEqual(body,{guest_name:'Group',bill_to:'',bill_to_address:'',advance:'',
    checkin:'2027-12-01',checkout:'',lines:[{description:'',rooms:'1',nights:'',rate:''}]});
  assert.deepEqual((await json(url+'/'+id)).value,first.value);
  assert.deepEqual((await json(url)).value,[{id,version,guest_name:'Group',checkin:body.checkin,checkout:''}]);
  assert.equal((await json('/api/invoices/direct/pdf','POST',body)).status,400);
  const complete={...body,bill_to:'Agency',bill_to_address:'Example address',checkout:'2027-12-03',
    advance:'2500.25',lines:[{description:'Heritage CP',rooms:1,nights:2,rate:'4500.50'}]};
  const updated=await json(url,'POST',{id,version,body:complete});
  assert.equal(updated.status,200);
  assert.deepEqual(updated.value,{id,version:2,body:complete});
  assert.equal((await json(url,'POST',first.value)).status,409);
  assert.equal((await json(url,'POST',{id,body})).status,400);
  const copy=await json(url,'POST',{body:{...complete,guest_name:'Another group'}});
  assert.equal(copy.status,201);
  assert.notEqual(copy.value.id,id);
  assert.equal(copy.value.version,1);
  assert.deepEqual((await json(url+'/'+id)).value,updated.value);
  const pdf=await fetch(base+'/api/invoices/direct/pdf',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(updated.value.body)});
  assert.equal(pdf.status,200);
  await pdf.arrayBuffer();
  assert.equal((await json(url)).value.length,2);
  for(const table of ['bookings','payments','invoices','expenses'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
  assert.equal(db.prepare('SELECT last_number FROM invoice_sequence').get().last_number,0);
}));
test('direct drafts reject invalid fields, IDs and out-of-range inputs',()=>fixture(async({json})=>{
  const url='/api/invoices/drafts';
  for(const invalid of [{guest_name:'  '},{guest_name:2},{advance:-1},{checkin:'2027-02-29'},
    {checkin:'2027-01-01',checkout:'2026-12-31'},{bill_to_address:'x'.repeat(501)},
    {lines:[null]},{lines:Array(21).fill({})},{lines:[{rooms:8}]},{lines:[{nights:'-1'}]},
    {lines:[{rate:'3.456'}]},{lines:[{description:'x'.repeat(201)}]}]){
    assert.equal((await json(url,'POST',{body:{guest_name:'Guest',...invalid}})).status,400);
  }
  assert.equal((await json(url+'/1234')).status,404);
  assert.equal((await json(url+'/invalid')).status,404);
  assert.deepEqual((await json(url)).value,[]);
}));

test('existing v13 hotel can save and reopen a draft after the additive upgrade',()=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'fl-draft-'));
  const file=path.join(folder,'test.sqlite');
  let db;
  try{
    db=openDatabase(file);
    db.exec('DROP TABLE direct_proforma_drafts');
    db.close();
    db=openDatabase(file);
    const saved=saveDirectDraft(db,{body:{guest_name:'Draft group',advance:'0.00'}});
    db.close();
    db=openDatabase(file);
    assert.deepEqual(getDirectDraft(db,saved.id),saved);
    assert.equal(db.pragma('user_version',{simple:true}),13);
  }finally{
    if(db?.open)db.close();
    fs.rmSync(folder,{recursive:true,force:true});
  }
});
