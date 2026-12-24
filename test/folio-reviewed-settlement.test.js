import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {findCombinedReceipt,getGuestFolio,settleCombined,settleRoomBill} from '../src/folio.js';
import {createRestaurantBill,importMenuCsv,listMenu} from '../src/restaurant.js';
import {createApp} from '../src/server.js';

const actor={id:0,username:'owner',role:'owner'};
function fixture(){
  const db=openDatabase(':memory:');
  const id=Number(db.prepare(`INSERT INTO bookings (guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
    VALUES('Reviewed Synthetic','2027-06-01','2027-06-02',1,'Unassigned',450000,'checked_in')`).run().lastInsertRowid);
  importMenuCsv(db,'name,category,price,tax_rate\nDinner,Food,1500,0');
  const addFood=()=>createRestaurantBill(db,{booking_id:id,payment_method:'room',items:[{menu_item_id:listMenu(db)[0].id,quantity:1}]});
  const counts=()=>['payments','restaurant_settlements','folio_settlement_requests','operation_audit'].map(table=>db.prepare('SELECT COUNT(*) n FROM '+table).get().n);
  return {db,id,addFood,counts};
}
test('new room charge between review and combined payment returns explicit HTTP no-write conflict',async()=>{
  const {db,id,addFood,counts}=fixture();
  const server=createApp(db).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const route='http://127.0.0.1:'+server.address().port+'/api/bookings/'+id+'/folio';
  const post=body=>fetch(route+'/settle-combined',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  try{
    const quote=await (await fetch(route)).json();
    assert.equal(quote.combined_due_paise,450000);
    const body={method:'cash',accommodation_method:'upi',request_id:randomUUID(),review_token:quote.review_token};
    addFood();const before=counts();
    assert.equal(getGuestFolio(db,id).combined_due_paise,600000);
    const stale=await post(body);
    assert.equal(stale.status,409);
    assert.equal((await stale.json()).code,'FOLIO_REVIEW_STALE');
    assert.deepEqual(counts(),before);
    const missing=await post({method:'cash',request_id:randomUUID()});
    assert.equal(missing.status,400);assert.deepEqual(counts(),before);
    const fresh={...body,request_id:randomUUID(),review_token:getGuestFolio(db,id).review_token};
    const paid=await post(fresh);assert.equal(paid.status,201);
    assert.equal((await paid.json()).total_paid_paise,600000);
    const settledCounts=counts();
    const replay=await post(fresh);
    assert.equal(replay.status,200);assert.equal((await replay.json()).already_recorded,true);
    assert.deepEqual(counts(),settledCounts);
    const tampered=await post({...fresh,review_token:quote.review_token});
    assert.equal(tampered.status,400);assert.deepEqual(counts(),settledCounts);
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
test('unchanged total cannot authorize changed accommodation/restaurant allocation or substituted food IDs',()=>{
  const {db,id,addFood,counts}=fixture();
  try{
    const firstQuote=getGuestFolio(db,id);
    db.prepare("INSERT INTO payments(booking_id,amount_paise,method) VALUES(?,150000,'cash')").run(id);
    const firstFood=addFood();
    const changed=getGuestFolio(db,id);
    assert.equal(changed.combined_due_paise,firstQuote.combined_due_paise);
    const before=counts();
    assert.throws(()=>settleCombined(db,id,'cash',actor,{review_token:firstQuote.review_token,request_id:randomUUID()}),{code:'FOLIO_REVIEW_STALE'});
    assert.deepEqual(counts(),before);
    settleRoomBill(db,id,firstFood.id,'cash');addFood();
    const replacement=getGuestFolio(db,id);
    assert.equal(replacement.combined_due_paise,changed.combined_due_paise);
    assert.equal(replacement.accommodation.due_paise,changed.accommodation.due_paise);
    const beforeReplacement=counts();
    assert.throws(()=>settleCombined(db,id,'cash',actor,{review_token:changed.review_token,request_id:randomUUID()}),{code:'FOLIO_REVIEW_STALE'});
    assert.deepEqual(counts(),beforeReplacement);
  }finally{db.close();}
});
test('legacy review-less request markers replay original response only; new legacy write fails closed',()=>{
  const {db,id,counts}=fixture();
  try{
    const request_id=randomUUID();
    const fingerprint=createHash('sha256').update(JSON.stringify({kind:'combined',booking_id:id,bill_id:null,method:'cash',accommodation_method:'cash',bank_reference:''})).digest('hex');
    const response={booking_id:id,settlement_group:'historical',total_paid_paise:450000};
    db.prepare('INSERT INTO folio_settlement_requests(request_id,kind,booking_id,fingerprint,response_json) VALUES(?,?,?,?,?)').run(request_id,'combined',id,fingerprint,JSON.stringify(response));
    const before=counts();
    assert.deepEqual(settleCombined(db,id,'cash',actor,{request_id}),{...response,already_recorded:true});
    assert.throws(()=>settleCombined(db,id,'cash',actor,{request_id:randomUUID()}),/Review the current folio/);
    assert.deepEqual(counts(),before);
  }finally{db.close();}
});
test('combined receipt checks bind the booking, operator and request without posting again',()=>{
  const {db,id,addFood,counts}=fixture();
  try{
    const request_id=randomUUID();
    assert.equal(findCombinedReceipt(db,id,request_id,actor),null);
    addFood();
    const saved=settleCombined(db,id,'upi',actor,{request_id,review_token:getGuestFolio(db,id).review_token});
    const before=counts();
    assert.equal(findCombinedReceipt(db,id+1,request_id,actor),null);
    assert.equal(findCombinedReceipt(db,id,request_id,{...actor,id:7}),null);
    assert.equal(findCombinedReceipt(db,id,request_id,actor).settlement_group,saved.settlement_group);
    assert.deepEqual(counts(),before);
    addFood();
    const foodOnly=randomUUID();
    settleCombined(db,id,'cash',actor,{request_id:foodOnly,review_token:getGuestFolio(db,id).review_token});
    assert.equal(findCombinedReceipt(db,id,foodOnly,actor).restaurant_paid_paise,150000);
    assert.equal(findCombinedReceipt(db,id,request_id,actor).total_paid_paise,600000);
  }finally{db.close();}
});
