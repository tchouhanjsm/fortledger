import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';

const booking=(guest_name,checkin,checkout,room_ids,amount_paid=0,rooms_count=room_ids.length)=>({
  guest_name,company_name:'',checkin,checkout,rooms_count,room_ids,category:'Unassigned',
  meal_plan:'CP',nightly_rate:4500,amount_paid,advance_method:'upi',request_id:randomUUID()
});
async function fixture(run){
  const db=openDatabase(':memory:');
  let day='2027-01-09';
  const password='synthetic-booking-edit-password-123';
  for(const role of ['manager','frontdesk'])createStaff(db,{username:'edit-'+role,display_name:role,role,password});
  const server=createApp(db,{authRecord:createPasswordRecord(password),businessDate:()=>day}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(path,method='GET',body,cookie)=>{
    const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
      body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  try{
    const login=async username=>(await request('/api/auth/login','POST',{username,password})).cookie;
    const [owner,manager,desk]=await Promise.all(['owner','edit-manager','edit-frontdesk'].map(login));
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
    await run({db,request,owner,manager,desk,current,create,change,status,review,setDay:value=>day=value});
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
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
