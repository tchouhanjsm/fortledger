import {randomBytes,createHash} from 'node:crypto';
import { bookingTotals,nightsBetween,toPaise } from './finance.js';
import {hotelBusinessDate} from './hotel-clock.js';
import { FIXED_TERMS } from './terms.js';
import { invoiceQuantity,normalizeInvoiceInput,normalizeDirectInvoiceInput } from './invoice-lines.js';
import { NET_PAYMENTS_SQL } from './payment-ledger.js';
import { getBusinessSettings } from './business-settings.js';
import {getActiveLogoId} from './hotel-logo.js';
import {bookingEditToken} from './booking-transitions.js';

// A standalone payment request is a download, never a reservation or receipt.
export function directProforma(db,input){
  const details=normalizeDirectInvoiceInput(input);
  const issued_on=hotelBusinessDate();
  return {...details,kind:'direct',issued_on,
    number:'PF-'+issued_on.replaceAll('-','')+'-'+randomBytes(5).toString('hex').toUpperCase(),
    business:getBusinessSettings(db),logo_asset_id:getActiveLogoId(db),terms:FIXED_TERMS};
}

export function getBookingProforma(db,bookingId){
  if(!Number.isSafeInteger(bookingId)||bookingId<1)throw new Error('Invalid booking ID');
  const row=db.prepare("SELECT * FROM invoices WHERE booking_id=? AND kind='proforma'").get(bookingId);
  return row?{...row,snapshot:JSON.parse(row.snapshot)}:null;
}
export function createProforma(db,bookingId,input={},{requireReview=false,actor=null}={}){
  if(!Number.isSafeInteger(bookingId)||bookingId<1)throw new Error('Invalid booking ID');
  return db.transaction(()=>{
    const existing=getBookingProforma(db,bookingId);
    // The immutable original is returned before any new-write validation.
    // An uncertain retry can recover it, but cannot issue an edited document.
    if(existing)return {...existing,already_existed:true};
    const booking=db.prepare(`
      SELECT b.*,r.name AS room_name,
      ${NET_PAYMENTS_SQL} AS paid_paise
      FROM bookings b LEFT JOIN rooms r ON r.id=b.room_id WHERE b.id=?
    `).get(bookingId);
    if(!booking)throw new Error('Booking not found');
    if(booking.status==='cancelled')throw new Error('Cannot invoice a cancelled booking');
    const roomIds=db.prepare('SELECT room_id FROM booking_room_allocations WHERE booking_id=? ORDER BY room_id').pluck().all(bookingId);
    if(((requireReview||input.expected_edit_token!==undefined)&&input.expected_edit_token!==bookingEditToken(booking,roomIds))||
      ((requireReview||input.expected_actor_id!==undefined)&&input.expected_actor_id!==actor?.id)){
      const error=new Error('Booking details or recorded payment changed since review, or review is missing. No proforma was issued. Refresh the booking review before issuing.');
      error.code='STALE_PROFORMA_REVIEW';throw error;
    }
    const details=normalizeInvoiceInput(input,booking);
    const totals=bookingTotals(booking);
    // A proforma is an immutable presentation of the agreed reservation,
    // not an independent charge ledger. Custom descriptions/splits may vary,
    // but the customer-facing amount must match the guest folio.
    if(details.total_paise!==totals.total_paise)
      throw new Error('Proforma accommodation total must equal the booked stay total ('+
        (totals.total_paise/100).toFixed(2)+' INR). Edit the booking before issuing a proforma; do not create an unrecorded charge adjustment.');
    const paid_paise=totals.paid_paise;
    const next=db.prepare('UPDATE invoice_sequence SET last_number=last_number+1 WHERE id=1 RETURNING last_number').get().last_number;
    const issueDate=hotelBusinessDate();
    const year=Number(issueDate.slice(0,4));
    const number='GH-'+year+'-'+String(next).padStart(3,'0');
    const snapshot={
      number,kind:'proforma',issued_on:issueDate,
      ...details,business:getBusinessSettings(db),logo_asset_id:getActiveLogoId(db),company_name:booking.company_name,
      category:booking.category,room_name:booking.room_name,
      rooms_count:booking.rooms_count,meal_plan:booking.meal_plan,
      nightly_rate_paise:booking.nightly_rate_paise,nights:totals.nights,
      paid_paise,due_paise:Math.max(0,details.total_paise-paid_paise),
      credit_paise:Math.max(0,paid_paise-details.total_paise),
      terms:FIXED_TERMS
    };
    const result=db.prepare("INSERT INTO invoices(booking_id,kind,number,snapshot) VALUES(?,'proforma',?,?)")
      .run(bookingId,number,JSON.stringify(snapshot));
    return {id:Number(result.lastInsertRowid),booking_id:bookingId,kind:'proforma',number,snapshot,already_existed:false};
  }).immediate();
}

export function getInvoice(db,id){
  const row=db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  return row?{...row,snapshot:JSON.parse(row.snapshot)}:null;
}

export function listInvoices(db){
  return db.prepare("SELECT id,booking_id,kind,number,created_at,snapshot FROM invoices ORDER BY id DESC").all()
    .map(row=>({...row,snapshot:JSON.parse(row.snapshot)}));
}

// Drafts intentionally allow incomplete lines. The PDF route still requires
// complete, validated amounts and dates. Never persist derived totals or IDs
// from the form as booking or payment references.
function draftText(value,max){
  if(value==null)return '';
  if(typeof value!=='string'||value.length>max)throw new Error('Invalid or overly long draft field');
  return value.trim();
}
function draftDate(value){
  const day=draftText(value,10);
  if(!day)return '';
  const date=new Date(day+'T00:00:00Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==day)
    throw new Error('Enter a valid stay date');
  return day;
}
function draftNumber(value,field){
  if(value==null||value==='')return '';
  if(field)invoiceQuantity(value,field);
  else if(String(value).length>20||toPaise(value)>1e11)throw new Error('Amount is too high');
  return value;
}
function draftBody(input){
  const guest_name=draftText(input?.guest_name,150);
  if(!guest_name)throw new Error('Enter a guest or group name to save this draft');
  const checkin=draftDate(input.checkin),checkout=draftDate(input.checkout);
  if(checkin&&checkout&&nightsBetween(checkin,checkout)>366)throw new Error('Stay exceeds 366 nights');
  const lines=input.lines??[];
  if(!Array.isArray(lines)||lines.length>20)throw new Error('Use up to 20 accommodation lines');
  return {guest_name,checkin,checkout,bill_to:draftText(input.bill_to,150),
    bill_to_address:draftText(input.bill_to_address,500),advance:draftNumber(input.advance),
    lines:lines.map(line=>{
      if(!line||typeof line!=='object'||Array.isArray(line))throw new Error('Invalid accommodation line');
      return {description:draftText(line.description,200),rooms:draftNumber(line.rooms,'rooms'),
        nights:draftNumber(line.nights,'nights'),rate:draftNumber(line.rate)};
    })};
}
export function listDirectDrafts(db){
  return db.prepare(`SELECT id,version,json_extract(body,'$.guest_name') AS guest_name,
    json_extract(body,'$.checkin') AS checkin,json_extract(body,'$.checkout') AS checkout
    FROM direct_proforma_drafts ORDER BY updated_at DESC,id DESC`).all();
}
function decodeDraft(row){
  return row&&{id:row.id,version:row.version,body:JSON.parse(row.body)};
}
export function getDirectDraft(db,id){
  if(!/^[1-9]\d*$/.test(id)||!Number.isSafeInteger(Number(id)))return null;
  return decodeDraft(db.prepare('SELECT id,version,body FROM direct_proforma_drafts WHERE id=?').get(Number(id)));
}
function directDraftRequestKey(value){
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(value))
    throw new Error('Unique direct draft request ID required');
  return value;
}
function directDraftActor(actor){
  if(!actor||!Number.isSafeInteger(actor.id)||actor.id<0||!['owner','manager','frontdesk'].includes(actor.role))
    throw new Error('Authenticated invoice operator required');
  return actor.id;
}
export function findDirectDraftRequest(db,requestId,actor){
  const key=directDraftRequestKey(requestId),actorId=directDraftActor(actor);
  const marker=db.prepare('SELECT draft_id FROM direct_proforma_draft_requests WHERE request_id=? AND actor_id=?').get(key,actorId);
  if(!marker)return null;
  const draft=getDirectDraft(db,String(marker.draft_id));
  if(!draft)throw new Error('Saved draft reference is inconsistent; check the verified backup before continuing');
  return draft;
}
export function saveDirectDraft(db,input,{actor=null,requireRequest=false}={}){
  const body=JSON.stringify(draftBody(input?.body));
  const {id,version}=input;
  if(id==null&&version==null){
    if(!requireRequest&&input.request_id===undefined)
      return decodeDraft(db.prepare('INSERT INTO direct_proforma_drafts(body) VALUES(?) RETURNING id,version,body').get(body));
    const key=directDraftRequestKey(input.request_id),actorId=directDraftActor(actor);
    if((requireRequest||input.expected_actor_id!==undefined)&&input.expected_actor_id!==actorId){
      const error=new Error('Signed-in operator changed; no draft was saved.');error.code='DRAFT_REQUEST_MISMATCH';throw error;
    }
    const fingerprint=createHash('sha256').update(body).digest('hex');
    return db.transaction(()=>{
      const marker=db.prepare('SELECT * FROM direct_proforma_draft_requests WHERE request_id=?').get(key);
      if(marker){
        if(marker.actor_id!==actorId||marker.fingerprint!==fingerprint){
          const error=new Error('Draft request already used with different details. Check the earlier saved draft.');error.code='DRAFT_REQUEST_MISMATCH';throw error;
        }
        const draft=getDirectDraft(db,String(marker.draft_id));
        if(!draft)throw new Error('Saved draft reference is inconsistent; check the verified backup before continuing');
        return {...draft,already_recorded:true};
      }
      const draft=decodeDraft(db.prepare('INSERT INTO direct_proforma_drafts(body) VALUES(?) RETURNING id,version,body').get(body));
      db.prepare('INSERT INTO direct_proforma_draft_requests(request_id,draft_id,actor_id,fingerprint) VALUES(?,?,?,?)')
        .run(key,draft.id,actorId,fingerprint);
      return {...draft,already_recorded:false};
    }).immediate();
  }
  if(input.request_id!==undefined)throw new Error('A new draft request cannot update an existing editable draft');
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(version)||version<1)
    throw new Error('Draft ID and version required to update an existing draft');
  // Compare and update in one statement so another device cannot silently overwrite this draft.
  return decodeDraft(db.prepare(`UPDATE direct_proforma_drafts
    SET body=?,version=version+1,updated_at=datetime('now')
    WHERE id=? AND version=? RETURNING id,version,body`).get(body,id,version));
}
