import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {bookingEditMode} from '../src/booking-transitions.js';

const booking=(guest_name,checkin,checkout,room_ids,amount_paid=0,rooms_count=room_ids.length)=>({
  guest_name,company_name:'',checkin,checkout,rooms_count,room_ids,category:'Unassigned',
  meal_plan:'CP',nightly_rate:4500,amount_paid,advance_method:'upi',request_id:randomUUID()
});
async function fixture(run){
  const db=openDatabase(':memory:');
  let day='2027-01-09';
  const password='synthetic-booking-edit-password-123';
  for(const role of ['manager','frontdesk','cashier'])createStaff(db,{username:'edit-'+role,display_name:role,role,password});
  const server=createApp(db,{authRecord:createPasswordRecord(password),businessDate:()=>day}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  // Preserve the real transport diagnostic if a synthetic local HTTP call
  // fails. Never silently retry a potentially committed booking request.
  const fixtureFetch=async(path,options={})=>{
    try{return await fetch(base+path,options);}
    catch(error){
      const cause=error.cause;
      throw new Error('Fixture '+(options.method||'GET')+' '+path+' failed: '+error.message+
        (cause?' · '+[cause.code,cause.message].filter(Boolean).join(' '):''),{cause:error});
    }
  };
  const request=async(path,method='GET',body,cookie)=>{
    const response=await fixtureFetch(path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
      body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  try{
    const login=async username=>(await request('/api/auth/login','POST',{username,password})).cookie;
    const [owner,manager,desk,cashier]=await Promise.all(['owner','edit-manager','edit-frontdesk','edit-cashier'].map(login));
    const current=async id=>(await request('/api/bookings','GET',undefined,owner)).data.find(b=>b.id===id);
    const create=async(body,cookie=owner)=>{
      const saved=await request('/api/bookings','POST',body,cookie);
      assert.equal(saved.status,201,JSON.stringify(saved.data));return saved.data.id;
    };
    const change=(id,body,cookie=manager)=>request('/api/bookings/'+id,'PATCH',body,cookie);
    const status=(id,state,cookie=desk)=>request('/api/bookings/'+id+'/status','PATCH',{status:state},cookie);
    const review=(row,changes={})=>({
      guest_name:row.guest_name,guest_id:row.guest_id,company_name:row.company_name,
      checkin:row.checkin,checkout:row.checkout,rooms_count:row.rooms_count,room_ids:row.room_ids,
      category:row.category,meal_plan:row.meal_plan,nightly_rate:row.nightly_rate_paise/100,
      pickup_notes:row.pickup_notes,stay_notes:row.stay_notes,expected_edit_token:row.edit_review_token,...changes
    });
    await run({db,request,owner,manager,desk,cashier,current,create,change,status,review,setDay:value=>day=value,
      pdf:async id=>{const response=await fixtureFetch('/api/invoices/'+id+'/pdf',{headers:{Cookie:owner}});assert.equal(response.status,200);return Buffer.from(await response.arrayBuffer());}});
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
}

// Compare actual visible content, not PDFKit's regenerated metadata. File
// paths are portable to Windows Poppler; only ENOENT skips extraction.
function assertOriginalPdfUnchanged(originalPdf,afterPdf,expected){
  assert.equal(originalPdf.subarray(0,5).toString(),'%PDF-');
  assert.equal(afterPdf.subarray(0,5).toString(),'%PDF-');
  const pdfDir=mkdtempSync(join(tmpdir(),'fortledger-proforma-review-'));
  try{
    const extract=(name,pdfBuffer)=>{
      const input=join(pdfDir,name+'.pdf'),output=join(pdfDir,name+'.txt');
      writeFileSync(input,pdfBuffer);
      const result=spawnSync('pdftotext',['-enc','UTF-8',input,output],{encoding:'utf8'});
      if(result.error?.code==='ENOENT')return null;
      if(result.error)throw result.error;
      assert.equal(result.status,0,'pdftotext '+name+' failed: '+(result.stderr||result.stdout||result.signal||'no diagnostic'));
      return readFileSync(output);
    };
    const originalText=extract('original',originalPdf);
    if(originalText!==null){
      const afterText=extract('after',afterPdf);
      assert.deepEqual(afterText,originalText);
      assert.match(afterText.toString(),expected);
    }
  }finally{rmSync(pdfDir,{recursive:true,force:true});}
}
test('ordinary concurrent booking editors cannot silently overwrite another edit or a newly recorded advance',()=>fixture(async({db,request,owner,manager,desk,current,create,change,review})=>{
  const guest=await request('/api/guests','POST',{name:'Synthetic returning guest'},desk);
  assert.equal(guest.status,201);
  const id=await create({...booking('Synthetic paid booking','2027-02-01','2027-02-02',[3],1500),guest_id:guest.data.id});
  const [managerView,deskView]=await Promise.all([current(id),current(id)]);
  assert.equal(managerView.edit_review_token,deskView.edit_review_token);
  assert.equal((await change(id,{...review(managerView),expected_edit_token:undefined,nightly_rate:5500},manager)).status,409);
  assert.equal((await change(id,review(managerView,{room_ids:[4],nightly_rate:5500}),manager)).status,200);
  const after=await current(id);assert.notEqual(after.edit_review_token,managerView.edit_review_token);
  const audits=db.prepare('SELECT COUNT(*) n FROM operation_audit').get().n;
  const stale=await change(id,review(deskView,{company_name:'Desk update'}),desk);
  assert.equal(stale.status,409);assert.equal(stale.data.code,'STALE_BOOKING_EDIT');
  assert.deepEqual(await current(id),after);assert.equal(db.prepare('SELECT COUNT(*) n FROM operation_audit').get().n,audits);
  assert.deepEqual([after.nightly_rate_paise,after.room_ids,after.paid_paise,after.due_paise,after.guest_id],[550000,[4],150000,400000,guest.data.id]);
  assert.equal((await change(id,review(after,{company_name:'Reviewed desk update'}),desk)).status,200);
  const beforeReceipt=await current(id);
  const receipt=await request('/api/bookings/'+id+'/payments','POST',{amount:500,method:'cash',request_id:randomUUID(),
    expected_due_paise:beforeReceipt.due_paise,expected_paid_paise:beforeReceipt.paid_paise,expected_total_paise:beforeReceipt.total_paise},owner);
  assert.equal(receipt.status,201);
  const newPaid=await current(id);
  assert.equal((await change(id,review(beforeReceipt,{nightly_rate:6000}),manager)).status,409);
  assert.deepEqual(await current(id),newPaid);
  assert.equal((await change(id,review(newPaid,{nightly_rate:6000,checkout:'2027-02-03'}),manager)).status,200);
  const final=await current(id);
  assert.deepEqual([final.nightly_rate_paise,final.total_paise,final.paid_paise,final.due_paise,final.room_ids,final.guest_id],[600000,1200000,200000,1000000,[4],guest.data.id]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE booking_id=?').get(id).n,2);
  // Ordinary equal-rate, category-held booking is independent of the other review.
  const next=await create(booking('Same-rate future group','2027-02-01','2027-02-03',[],0,2),desk);
  assert.equal((await change(next,review(await current(next),{room_ids:[5],nightly_rate:4500}),desk)).status,200);
  assert.deepEqual((await current(next)).room_ids,[5]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,0);
}));
test('checked-in edits keep a complete physical allocation and only validated, confirmed room moves dirty released rooms',()=>fixture(async({db,request,manager,desk,current,create,change,status,review,setDay})=>{
  const overstay=await create(booking('Overstaying synthetic guest','2027-01-09','2027-01-10',[5],4500));
  assert.equal((await status(overstay,'checked_in')).status,200);
  setDay('2027-01-10');
  const id=await create(booking('In-house group','2027-01-10','2027-01-12',[2],1500,2),manager);
  // Partial allocation is useful before arrival, not a physical check-in.
  assert.equal((await status(id,'checked_in')).status,400);
  assert.equal((await change(id,review(await current(id),{room_ids:[2,3]}),desk)).status,200);
  assert.equal((await status(id,'checked_in')).status,200);
  assert.equal((await request('/api/housekeeping/2','PATCH',{status:'dirty'},manager)).status,200);
  assert.equal((await request('/api/housekeeping/4','PATCH',{status:'dirty'},manager)).status,200);
  const before=await current(id);
  const snapshot=()=>({rooms:db.prepare('SELECT * FROM room_housekeeping ORDER BY room_id').all(),
    audits:db.prepare('SELECT COUNT(*) n FROM operation_audit').get().n});
  const original=snapshot();
  const deniedZero=await change(id,review(before,{room_ids:[],acknowledge_room_change:true}),desk);
  assert.equal(deniedZero.status,400);assert.match(deniedZero.data.error,/physically assigned/);
  const dirty=await change(id,review(before,{room_ids:[2,4],acknowledge_room_change:true}),desk);
  assert.equal(dirty.status,400);assert.match(dirty.data.error,/not ready/);
  const occupied=await change(id,review(before,{room_ids:[2,5],acknowledge_room_change:true}),desk);
  assert.equal(occupied.status,400);assert.match(occupied.data.error,/still occupied/);
  assert.deepEqual(snapshot(),original);assert.deepEqual(await current(id),before);
  assert.equal((await request('/api/housekeeping/4','PATCH',{status:'ready'},manager)).status,200);
  const readyState=snapshot();
  const unconfirmed=await change(id,review(before,{room_ids:[2,4]}),desk);
  assert.equal(unconfirmed.status,400);assert.match(unconfirmed.data.error,/Confirm the physical room change/);
  assert.deepEqual(snapshot(),readyState);assert.deepEqual(await current(id),before);
  assert.equal((await change(id,review(before,{room_ids:[2,4],acknowledge_room_change:true}),desk)).status,200);
  const moved=await current(id);
  assert.deepEqual([moved.status,moved.room_ids,moved.paid_paise],['checked_in',[2,4],150000]);
  const changedRooms=snapshot().rooms;
  assert.deepEqual(changedRooms.filter(r=>r.room_id!==3),readyState.rooms.filter(r=>r.room_id!==3),'Retained/new/other rooms remain unchanged');
  assert.equal(changedRooms.find(r=>r.room_id===3).status,'dirty');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM operation_audit WHERE action='housekeeping.room_move_dirty'").get().n,1);
  assert.equal((await change(id,review(moved,{nightly_rate:5000}),manager)).status,200,'Valid same-room edit works despite occupied retained room marked dirty');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM operation_audit WHERE action='housekeeping.room_move_dirty'").get().n,1);
  assert.deepEqual((await current(id)).room_ids,[2,4]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE booking_id=?').get(id).n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,0);
}));

test('category-only issued proforma permits only reviewed additions to physical rooms, preserving original contract',()=>fixture(async({db,request,owner,manager,desk,cashier,current,create,change,status,review,pdf})=>{
  assert.equal((await request('/api/rooms/5','PATCH',{name:'Synthetic alternate room',category:'Other category'},owner)).status,200);
  const id=await create(booking('Synthetic category group','2027-01-09','2027-01-10',[],1500,3));
  const beforeInvoice=await current(id);assert.equal(beforeInvoice.edit_mode,'edit');
  const issued=await request('/api/bookings/'+id+'/proforma','POST',{expected_edit_token:(await current(id)).edit_review_token,expected_actor_id:0},owner);
  assert.equal(issued.status,201);assert.equal(issued.data.snapshot.room_name,null);
  const invoiceId=issued.data.id;
  const documents=()=>({invoices:db.prepare('SELECT * FROM invoices ORDER BY id').all(),
    sequence:db.prepare('SELECT * FROM invoice_sequence').all(),payments:db.prepare('SELECT * FROM payments ORDER BY id').all()});
  const before=documents(),originalPdf=await pdf(invoiceId);
  const row=await current(id);assert.equal(row.edit_mode,'allocate');
  const actor=async cookie=>(await request('/api/me','GET',undefined,cookie)).data.id;
  const [ownerId,managerId,deskId]=await Promise.all([owner,manager,desk].map(actor));
  const body=(r,rooms,actorId)=>({mode:'allocate',room_ids:rooms,expected_edit_token:r.edit_review_token,expected_actor_id:actorId});
  assert.equal((await change(id,review(beforeInvoice,{room_ids:[1]}),manager)).status,400,'An editor opened before issuance cannot save full edits');
  assert.equal((await change(id,body(row,[1],managerId),cashier)).status,403);
  assert.equal((await change(id,body(row,[1],managerId),desk)).status,409);
  assert.equal((await change(id,{...body(row,[1],managerId),nightly_rate:1},manager)).status,400);
  assert.equal((await change(id,body(row,[999],managerId),manager)).status,400);
  assert.equal((await change(id,body(row,[5],managerId),manager)).status,400);
  assert.equal((await change(id,body(row,[1,2,3,4],managerId),manager)).status,409);
  assert.equal((await change(id,body(row,[1,1],managerId),manager)).status,409);
  await create(booking('Other assigned guest','2027-01-09','2027-01-10',[7]));
  const outage=await request('/api/maintenance','POST',{room_id:6,title:'Synthetic repair',priority:'urgent',blocks_room:true,start_date:'2027-01-09',end_date:'2027-01-10'},owner);
  assert.equal(outage.status,201);
  assert.equal((await change(id,body(row,[7],managerId),manager)).status,409);
  assert.equal((await change(id,body(row,[6],managerId),manager)).status,409);
  assert.deepEqual(await current(id),row);
  assert.equal((await change(id,body(row,[1],managerId),manager)).status,200);
  const partial=await current(id);assert.equal(partial.edit_mode,'allocate');assert.deepEqual(partial.room_ids,[1]);
  assert.equal((await change(id,body(row,[2],deskId),desk)).status,409);
  assert.equal((await change(id,body(partial,[2,3],deskId),desk)).status,409);
  assert.equal((await status(id,'checked_in')).status,400);
  assert.equal((await change(id,body(partial,[1,2],deskId),desk)).status,200);
  assert.equal((await change(id,body(await current(id),[1,2,3],ownerId),owner)).status,200);
  const complete=await current(id);assert.equal(complete.edit_mode,'locked');assert.deepEqual(complete.room_ids,[1,2,3]);
  assert.deepEqual([complete.total_paise,complete.paid_paise,complete.due_paise],[1350000,150000,1200000]);
  assert.equal((await status(id,'checked_in')).status,200);
  assert.equal((await change(id,body(await current(id),[1,2,3],ownerId),owner)).status,400);
  const folio=await request('/api/bookings/'+id+'/folio','GET',undefined,owner);
  assert.equal(folio.status,200);assert.equal(folio.data.combined_due_paise,1200000);
  assert.deepEqual(documents(),before);
  const afterPdf=await pdf(invoiceId);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM operation_audit WHERE action='booking.updated' AND entity_id=?").get(id).n,3);
  const single=await create(booking('Synthetic single category','2027-01-20','2027-01-21',[],0,1));
  assert.equal((await request('/api/bookings/'+single+'/proforma','POST',{expected_edit_token:(await current(single)).edit_review_token,expected_actor_id:0},owner)).status,201);
  const singleView=await current(single);
  assert.equal((await change(single,body(singleView,[4],ownerId),owner)).status,200);
  assert.deepEqual([(await current(single)).room_ids,(await current(single)).room_id],[[4],4]);
  const custom=await create(booking('Synthetic named description','2027-02-01','2027-02-02',[],0,1));
  assert.equal((await request('/api/bookings/'+custom+'/proforma','POST',{expected_edit_token:(await current(custom)).edit_review_token,expected_actor_id:0,lines:[{description:'Named physical room promise',rooms:1,nights:1,rate:4500}]},owner)).status,201);
  assert.equal((await current(custom)).edit_mode,'locked');
  assert.equal((await change(custom,body(await current(custom),[1],ownerId),owner)).status,400);
  const named=await create(booking('Synthetic already named room','2027-02-03','2027-02-04',[1]));
  assert.equal((await request('/api/bookings/'+named+'/proforma','POST',{expected_edit_token:(await current(named)).edit_review_token,expected_actor_id:0},owner)).status,201);
  assert.equal((await current(named)).edit_mode,'locked');
  const cancelled=await create(booking('Synthetic cancelled category','2027-02-05','2027-02-06',[],0,1));
  assert.equal((await request('/api/bookings/'+cancelled+'/proforma','POST',{expected_edit_token:(await current(cancelled)).edit_review_token,expected_actor_id:0},owner)).status,201);
  assert.equal((await status(cancelled,'cancelled')).status,200);
  assert.equal((await change(cancelled,body(await current(cancelled),[1],ownerId),owner)).status,400);
  // External PDF extraction is synchronous and can take seconds on a
  // contended CI runner. Finish all loopback HTTP assertions first rather
  // than leave pooled HTTP connections idle across the blocked event loop.
  assertOriginalPdfUnchanged(originalPdf,afterPdf,/Unassigned - CP basis/);
}));

test('ambiguous older or malformed proforma snapshots fail closed without breaking booking reads',()=>{
  const row={id:1,status:'reserved',checkin:'2027-01-09',checkout:'2027-01-10',
    rooms_count:1,category:'Unassigned',meal_plan:'CP',nightly_rate_paise:450000,paid_paise:0};
  const snapshot={kind:'proforma',room_name:null,category:row.category,checkin:row.checkin,checkout:row.checkout,
    rooms_count:1,meal_plan:'CP',nightly_rate_paise:450000,nights:1,total_paise:450000,lines:[null]};
  for(const value of ['invalid JSON','null','{}',JSON.stringify(snapshot),JSON.stringify({...snapshot,lines:undefined})]){
    const db={prepare:()=>({get:()=>({snapshot:value})})};
    assert.equal(bookingEditMode(db,row,[]),'locked');
  }
});

test('authenticated booking proforma requires exact reviewed booking and paid state, recovers one immutable original',()=>fixture(async({db,request,owner,manager,desk,cashier,current,create,change,review,pdf})=>{
  const id=await create({...booking('Synthetic proforma guest','2027-03-01','2027-03-02',[1],1500),company_name:'Original company'});
  const route='/api/bookings/'+id+'/proforma';
  const initial=await current(id);
  const managerId=(await request('/api/me','GET',undefined,manager)).data.id;
  const deskId=(await request('/api/me','GET',undefined,desk)).data.id;
  const reviewInput=(row,actorId,recipient)=>({expected_edit_token:row.edit_review_token,expected_actor_id:actorId,
    guest_name:row.guest_name,bill_to:recipient,bill_to_address:'Synthetic company address',
    lines:[{description:'Synthetic '+recipient,rooms:row.rooms_count,nights:row.nights,rate:row.nightly_rate_paise/100}]});
  assert.equal((await request(route,'GET',undefined,manager)).data.invoice,null);
  assert.equal((await request(route,'GET',undefined,cashier)).status,403);
  assert.equal((await request(route,'POST',{},manager)).status,409);
  assert.equal((await request(route,'POST',reviewInput(initial,deskId,'Wrong operator'),manager)).status,409);
  assert.equal((await request('/api/bookings/'+id+'/payments','POST',{amount:500,method:'cash',request_id:randomUUID(),
    expected_due_paise:initial.due_paise,expected_paid_paise:initial.paid_paise,expected_total_paise:initial.total_paise},desk)).status,201);
  const stalePaid=await request(route,'POST',reviewInput(initial,managerId,'Stale amount'),manager);
  assert.equal(stalePaid.status,409);assert.equal(stalePaid.data.code,'STALE_PROFORMA_REVIEW');
  const afterPayment=await current(id);
  assert.equal((await change(id,review(afterPayment,{checkin:'2027-03-02',checkout:'2027-03-04',nightly_rate:5000}),desk)).status,200);
  const staleContract=await request(route,'POST',reviewInput(afterPayment,managerId,'Stale dates'),manager);
  assert.equal(staleContract.status,409);assert.equal(staleContract.data.code,'STALE_PROFORMA_REVIEW');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,0);
  assert.equal(db.prepare('SELECT last_number FROM invoice_sequence').get().last_number,0);
  const latest=await current(id),payments=db.prepare('SELECT * FROM payments ORDER BY id').all();
  const [left,right]=await Promise.all([
    request(route,'POST',reviewInput(latest,managerId,'Manager recipient'),manager),
    request(route,'POST',reviewInput(latest,deskId,'Desk recipient'),desk)
  ]);
  assert.deepEqual([left.status,right.status].sort(),[200,201]);
  const issued=left.status===201?left.data:right.data,recovered=left.status===200?left.data:right.data;
  assert.equal(recovered.already_existed,true);assert.equal(issued.already_existed,false);
  assert.equal(recovered.id,issued.id);assert.deepEqual(recovered.snapshot,issued.snapshot);
  assert.deepEqual([issued.snapshot.checkin,issued.snapshot.checkout,issued.snapshot.total_paise,issued.snapshot.paid_paise,issued.snapshot.due_paise],
    ['2027-03-02','2027-03-04',1000000,200000,800000]);
  const snapshot=db.prepare('SELECT * FROM invoices WHERE id=?').get(issued.id),originalPdf=await pdf(issued.id);
  // A lost response and changed retry can only retrieve the original.
  const changedRetry=await request(route,'POST',reviewInput(initial,managerId,'Never issued revised recipient'),manager);
  assert.equal(changedRetry.status,200);assert.equal(changedRetry.data.already_existed,true);
  assert.deepEqual(changedRetry.data.snapshot,issued.snapshot);
  const lookup=await request(route,'GET',undefined,owner);
  assert.equal(lookup.data.invoice.id,issued.id);assert.deepEqual(lookup.data.invoice.snapshot,issued.snapshot);
  assert.deepEqual(db.prepare('SELECT * FROM invoices WHERE id=?').get(issued.id),snapshot);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,1);
  assert.equal(db.prepare('SELECT last_number FROM invoice_sequence').get().last_number,1);
  assert.deepEqual(db.prepare('SELECT * FROM payments ORDER BY id').all(),payments);
  assertOriginalPdfUnchanged(originalPdf,await pdf(issued.id),new RegExp(issued.snapshot.bill_to));
}));
