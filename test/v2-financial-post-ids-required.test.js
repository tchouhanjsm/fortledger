import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {importMenuCsv,listMenu} from '../src/restaurant.js';

test('public booking/payment/restaurant POSTs require stable client IDs and replay unchanged intents exactly once',async()=>{
  const db=openDatabase(':memory:');
  importMenuCsv(db,'name,category,price,tax_rate\nTea,Drinks,150,5');
  const server=createApp(db,{authRecord:createPasswordRecord('synthetic-auth-financial-ids-strong')}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const root='http://127.0.0.1:'+server.address().port;
  const login=await fetch(root+'/api/auth/login',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({
      username:'owner',password:'synthetic-auth-financial-ids-strong'
    })});
  assert.equal(login.status,200);
  let cookie=login.headers.get('set-cookie').split(';')[0];
  const post=async(path,body)=>{
    const res=await fetch(root+path,{method:'POST',
      headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
    return {status:res.status,payload:await res.json()};
  };
  try{
    const booking={guest_name:'Mandatory Key Guest',checkin:'2027-09-01',
      checkout:'2027-09-02',rooms_count:1,category:'Unassigned',
      meal_plan:'CP',nightly_rate:4500,amount_paid:0};
    const noBooking=await post('/api/bookings',booking);
    assert.equal(noBooking.status,400);
    assert.match(noBooking.payload.error,/request_id/);
    const request_id=randomUUID();
    const created=await post('/api/bookings',{...booking,request_id});
    assert.equal(created.status,201);
    const replay=await post('/api/bookings',{...booking,request_id});
    assert.equal(replay.status,200);
    assert.equal(replay.payload.id,created.payload.id);
    assert.equal((await post('/api/bookings',{...booking,guest_name:'Other Guest',request_id})).status,400);
    const payPath='/api/bookings/'+created.payload.id+'/payments';
    assert.equal((await post(payPath,{amount:100,method:'upi'})).status,400);
    const payment={request_id:randomUUID(),amount:100,method:'upi',
      expected_due_paise:450000,expected_paid_paise:0,expected_total_paise:450000};
    assert.equal((await post(payPath,{request_id:randomUUID(),amount:100,method:'upi'})).status,409);
    assert.equal((await post(payPath,{...payment,expected_actor_id:-1})).status,409);
    assert.equal(db.prepare('SELECT count(*) n FROM payments').get().n,0);
    assert.equal((await post(payPath,payment)).status,201);
    assert.equal((await post(payPath,{...payment,request_id:randomUUID()})).status,409);
    assert.equal((await post(payPath,payment)).status,200);
    assert.equal((await post(payPath,{...payment,amount:'100.00'})).status,200);
    const lookupPath=payPath+'/request/'+payment.request_id;
    const lookup=async(path=lookupPath)=>{
      const res=await fetch(root+path,{headers:{Cookie:cookie}});
      return {status:res.status,payload:await res.json()};
    };
    const found=await lookup();
    assert.equal(found.status,200);
    assert.equal(found.payload.payment.amount_paise,10000);
    assert.equal(found.payload.payment.booking_id,created.payload.id);
    assert.equal((await lookup('/api/bookings/999/payments/request/'+payment.request_id)).payload.payment,null);
    const ownerCookie=cookie;
    for(const role of ['manager','frontdesk']){
      const username='pay-'+role,password='payment-test-synthetic-pass-123';
      createStaff(db,{username,display_name:role,role,password});
      const session=await fetch(root+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({username,password})});
      assert.equal(session.status,200);
      cookie=session.headers.get('set-cookie').split(';')[0];
      assert.equal((await lookup()).status,200);
      assert.equal((await lookup()).payload.payment,null);
      assert.equal((await post(payPath,payment)).status,400);
      const currentPaid=db.prepare('SELECT SUM(amount_paise) AS paid FROM payments WHERE booking_id=?').get(created.payload.id).paid;
      const mine={...payment,request_id:randomUUID(),expected_paid_paise:currentPaid,expected_due_paise:450000-currentPaid};
      assert.equal((await post(payPath,mine)).status,201);
      assert.equal((await lookup(payPath+'/request/'+mine.request_id)).payload.payment.amount_paise,10000);
      assert.equal((await post(payPath,mine)).status,200);
    }
    cookie=ownerCookie;

    // The original booking/payment owner session remains valid; authenticated
    // restaurant sales now require a separate restaurant cashier identity.
    createStaff(db,{username:'pos-test',display_name:'POS Test',role:'cashier',
      password:'pos-test-synthetic-password-123'});
    const posLogin=await fetch(root+'/api/auth/login',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({
        username:'pos-test',password:'pos-test-synthetic-password-123'
      })});
    assert.equal(posLogin.status,200);
    cookie=posLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await lookup()).status,403);
    const item=listMenu(db)[0];
    const bill={payment_method:'cash',items:[{menu_item_id:item.id,quantity:1,
      unit_price_paise:item.price_paise,tax_rate:item.tax_rate}]};
    assert.equal((await post('/api/restaurant/bills',bill)).status,400);
    const billRequest={...bill,request_id:randomUUID()};
    assert.equal((await post('/api/restaurant/bills',billRequest)).status,201);
    assert.equal((await post('/api/restaurant/bills',billRequest)).status,200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n,1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments').get().n,3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM restaurant_bills').get().n,1);
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
