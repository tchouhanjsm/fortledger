import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {importMenuCsv,listMenu,createRestaurantBill} from '../src/restaurant.js';
import {settleRoomBill,getGuestFolio} from '../src/folio.js';
import {matchesWorkQueue} from '../public/booking-work-queue.js';

test('fully paid checked-out accommodation with unpaid food stays in the receive-money queue',async()=>{
  const db=openDatabase(':memory:');
  importMenuCsv(db,'name,category,price,tax_rate\nDinner,Food,750,0');
  const id=Number(db.prepare(`INSERT INTO bookings(guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
    VALUES('Synthetic food balance','2026-12-01','2026-12-02',1,'Unassigned',450000,'checked_in')`).run().lastInsertRowid);
  db.prepare("INSERT INTO payments(booking_id,amount_paise,method) VALUES(?,450000,'cash')").run(id);
  const bill=createRestaurantBill(db,{payment_method:'room',booking_id:id,items:[{menu_item_id:listMenu(db)[0].id,quantity:2}]});
  db.prepare("UPDATE bookings SET status='checked_out' WHERE id=?").run(id);
  const server=createApp(db).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const find=async()=>{const r=await fetch(base+'/api/bookings');assert.equal(r.status,200);return (await r.json()).find(b=>b.id===id);};
  try{
    const before=await find();
    assert.equal(before.due_paise,0);
    assert.equal(before.restaurant_due_paise,150000);
    assert.equal(before.combined_due_paise,getGuestFolio(db,id).combined_due_paise);
    assert.equal(matchesWorkQueue(before,'outstanding','2026-12-03'),true);
    settleRoomBill(db,id,bill.id,'cash');
    const after=await find();
    assert.equal(after.restaurant_due_paise,0);
    assert.equal(after.combined_due_paise,0);
    assert.equal(matchesWorkQueue(after,'outstanding','2026-12-03'),false);
    assert.equal(db.prepare('SELECT count(*) n FROM payments').get().n,1);
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
