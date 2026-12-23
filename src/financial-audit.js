import {toPaise} from './finance.js';
import {adjustedAccommodation} from './accommodation-adjustments.js';
import {NET_PAYMENTS_SQL} from './payment-ledger.js';
const METHODS=['cash','upi','card','bank','unrecorded'];
export const AUDIT_ENTITY_TYPES=Object.freeze(['booking','payment','refund','restaurant_bill',
  'restaurant_settlement','expense','housekeeping','daily_close','maintenance','checkout_case','guest','room','menu_item','restaurant_table','staff_user','staff_pin_policy','external_invoice_pdf','printer_device']);
export function ensureFinancialAuditSchema(db){
  const columns=new Set(db.pragma('table_info(payments)').map(x=>x.name));
  if(!columns.has('method'))
    db.exec("ALTER TABLE payments ADD COLUMN method TEXT NOT NULL DEFAULT 'unrecorded'");
  if(!columns.has('request_id'))
    db.exec('ALTER TABLE payments ADD COLUMN request_id TEXT');
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_request_id ON payments(request_id) WHERE request_id IS NOT NULL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS operation_audit (
      id INTEGER PRIMARY KEY,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      actor_id INTEGER,
      actor_username TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_operation_audit_entity
      ON operation_audit(entity_type,entity_id,id);
  `);
}
export function paymentMethod(value,{allowLegacy=false}={}){
  if(value===undefined||value===null||value===''){
    if(allowLegacy)return 'unrecorded';
    throw new Error('Choose payment method: cash, UPI, card or bank');
  }
  if(!METHODS.includes(value)||value==='unrecorded')
    throw new Error('Choose payment method: cash, UPI, card or bank');
  return value;
}
export function recordAudit(db,actor,action,entityType,entityId,details={}){
  if(!actor||!Number.isSafeInteger(entityId)||entityId<1)
    throw new Error('Invalid audit event');
  if(!/^[a-z][a-z_.]{2,60}$/.test(action)||!AUDIT_ENTITY_TYPES.includes(entityType))
    throw new Error('Invalid audit category');
  const safe=JSON.stringify(details);
  if(safe.length>4000)throw new Error('Audit detail exceeds allowed size');
  db.prepare(`INSERT INTO operation_audit
    (action,entity_type,entity_id,actor_id,actor_username,actor_role,details)
    VALUES(?,?,?,?,?,?,?)`).run(action,entityType,entityId,
      actor.id,actor.username,actor.role,safe);
}
export function auditEvents(db,{entityType,entityId,limit=100}={}){
  if(!AUDIT_ENTITY_TYPES.includes(entityType)||
     !Number.isSafeInteger(entityId)||entityId<1)
    throw new Error('Invalid audit request');
  if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw new Error('Invalid audit limit');
  return db.prepare(`SELECT id,action,entity_type,entity_id,actor_id,actor_username,actor_role,details,created_at
    FROM operation_audit WHERE entity_type=? AND entity_id=? ORDER BY id DESC LIMIT ?`)
    .all(entityType,entityId,limit).map(x=>({...x,details:JSON.parse(x.details)}));
}

/** Atomic receipt creation with replay detection. Existing old-client calls remain supported. */
export function recordHotelPayment(db,bookingId,input,actor,{requireReview=true}={}){
  if(!Number.isSafeInteger(bookingId)||bookingId<1)throw new Error('Invalid booking ID');
  if(!actor||!input||typeof input!=='object'||Array.isArray(input))
    throw new Error('Invalid payment details');
  const amount=toPaise(input.amount);
  if(amount<=0)throw new Error('Payment must be greater than zero');
  const method=paymentMethod(input.method,{allowLegacy:true});
  const note=String(input.note||'').trim().slice(0,200);
  const request_id=input.request_id;
  if(request_id!==undefined&&
     (typeof request_id!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(request_id)))
    throw new Error('Invalid payment request ID');
  return db.transaction(()=>{
    if(request_id){
      const previous=db.prepare('SELECT id,booking_id,amount_paise,method,note FROM payments WHERE request_id=?')
        .get(request_id);
      if(previous){
        if(!paymentRequestBelongsToActor(db,previous.id,actor)||previous.booking_id!==bookingId||previous.amount_paise!==amount||
          previous.method!==method||previous.note!==note)
          throw new Error('Payment request ID is already used with different details');
        return {id:previous.id,already_recorded:true};
      }
    }
    const booking=db.prepare(`SELECT b.*, ${NET_PAYMENTS_SQL} AS paid_paise FROM bookings b WHERE b.id=?`).get(bookingId);
    if(!booking)throw new Error('Booking not found');
    if(booking.status==='cancelled')throw new Error('Cannot record payments against a cancelled booking');
    // Compare the exact reviewed accommodation state INSIDE the write
    // transaction, after replay detection so a committed receipt is recoverable.
    // Paid/total guards also detect changed credit balances when due is zero.
    const reviewFields=['due_paise','paid_paise','total_paise'];
    let verifiedReview={};
    if(requireReview||reviewFields.some(field=>input['expected_'+field]!==undefined)){
      const current=adjustedAccommodation(db,booking);
      if(reviewFields.some(field=>!Number.isSafeInteger(input['expected_'+field])||
          input['expected_'+field]!==current[field])){
        const error=new Error('Accommodation balance changed or review missing. Refresh and confirm the current balance before recording payment.');
        error.code='STALE_PAYMENT_REVIEW';
        throw error;
      }
      if(amount>current.due_paise&&input.acknowledge_overpayment!==true)
        throw new Error('Payment exceeds the accommodation outstanding amount; explicitly confirm actual excess money received.');
      verifiedReview={reviewed_due_paise:current.due_paise,reviewed_paid_paise:current.paid_paise,
        reviewed_total_paise:current.total_paise,acknowledge_overpayment:amount>current.due_paise};
    }
    const result=db.prepare('INSERT INTO payments(booking_id,amount_paise,note,method,request_id) VALUES(?,?,?,?,?)')
      .run(bookingId,amount,note,method,request_id||null);
    const id=Number(result.lastInsertRowid);
    recordAudit(db,actor,'payment.recorded','payment',id,{booking_id:bookingId,amount_paise:amount,method,...verifiedReview});
    return {id,already_recorded:false};
  })();
}

function paymentRequestBelongsToActor(db,paymentId,actor){
  return Boolean(db.prepare(`SELECT 1 FROM operation_audit
    WHERE entity_type='payment' AND action='payment.recorded' AND entity_id=?
    AND (actor_id=? OR (actor_id IS NULL AND actor_username=?)) LIMIT 1`)
    .get(paymentId,actor.id,actor.username));
}

// Payment rows predate the actor columns used in expenses. The immutable
// payment.recorded audit entry is written in the same transaction as the
// direct payment; it is the authoritative actor binding for request recovery.
export function findHotelPaymentRequest(db,bookingId,requestId,actor){
  if(!actor||!Number.isSafeInteger(bookingId)||bookingId<1||
    typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId))
    throw new Error('Invalid payment request lookup');
  const payment=db.prepare(`SELECT id,booking_id,amount_paise,method,created_at
    FROM payments WHERE booking_id=? AND request_id=?`).get(bookingId,requestId);
  return payment&&paymentRequestBelongsToActor(db,payment.id,actor)?payment:null;
}
