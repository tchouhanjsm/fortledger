import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {getGuestFolio,settleCombined} from '../src/folio.js';
import {recordHotelPayment} from '../src/financial-audit.js';

const actor={id:0,username:'owner',role:'owner'};
const newBooking=db=>Number(db.prepare(`INSERT INTO bookings
  (guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
  VALUES ('Reviewed guest','2027-01-12','2027-01-13',1,'Unassigned',450000,'reserved')`).run().lastInsertRowid);
const count=db=>db.prepare('SELECT COUNT(*) AS n FROM payments').get().n;
const review=folio=>Object.fromEntries(['due_paise','paid_paise','total_paise'].map(k=>['expected_'+k,folio.accommodation[k]]));

test('late direct payment cannot duplicate a completed combined settlement',()=>{
  const db=openDatabase(':memory:');
  try{
    const id=newBooking(db),folio=getGuestFolio(db,id);
    const delayed={...review(folio),amount:'4500',method:'upi',request_id:randomUUID()};
    settleCombined(db,id,'cash',actor,{request_id:randomUUID(),review_token:folio.review_token});
    assert.equal(count(db),1);
    assert.throws(()=>recordHotelPayment(db,id,delayed,actor),e=>e.code==='STALE_PAYMENT_REVIEW');
    assert.equal(count(db),1);
    const current=getGuestFolio(db,id);
    const excess={...review(current),amount:'10',method:'upi',request_id:randomUUID()};
    assert.throws(()=>recordHotelPayment(db,id,excess,actor),/exceeds/);
    const saved=recordHotelPayment(db,id,{...excess,acknowledge_overpayment:true},actor);
    assert.equal(count(db),2);
    const audited=JSON.parse(db.prepare("SELECT details FROM operation_audit WHERE entity_type='payment' AND entity_id=? AND action='payment.recorded'").get(saved.id).details);
    assert.equal(audited.reviewed_due_paise,0);assert.equal(audited.acknowledge_overpayment,true);
    // Exact committed replay returns original despite changed paid balance.
    assert.equal(recordHotelPayment(db,id,{...excess,acknowledge_overpayment:true},actor).id,saved.id);
    assert.equal(count(db),2);
    assert.throws(()=>recordHotelPayment(db,id,{...excess,request_id:randomUUID(),acknowledge_overpayment:true},actor),
      e=>e.code==='STALE_PAYMENT_REVIEW');
    assert.equal(count(db),2);
  }finally{db.close();}
});
