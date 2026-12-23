import {randomBytes} from 'node:crypto';
import { bookingTotals,nightsBetween,toPaise } from './finance.js';
import {hotelBusinessDate} from './hotel-clock.js';
import { FIXED_TERMS } from './terms.js';
import { normalizeInvoiceInput } from './invoice-lines.js';
import { NET_PAYMENTS_SQL } from './payment-ledger.js';
import { getBusinessSettings } from './business-settings.js';
import {getActiveLogoId} from './hotel-logo.js';

// A standalone payment request is a download, never a reservation or receipt.
export function directProforma(db,input){
  if(!Array.isArray(input?.lines)||typeof input.checkin!=='string'||typeof input.checkout!=='string')
    throw new Error('Enter stay dates and accommodation lines');
  const nights=nightsBetween(input.checkin,input.checkout);
  if(nights>366)throw new Error('Stay exceeds 366 nights');
  const details=normalizeInvoiceInput({...input,bill_to:input.bill_to||input.guest_name},
    {guest_name:input.guest_name,checkin:input.checkin,checkout:input.checkout});
  if(details.total_paise===0)throw new Error('Enter a positive room rate');
  if(details.lines.some(line=>line.nights>nights))
    throw new Error('Line nights exceed the stay dates');
  const paid_paise=toPaise(input.advance??0);
  if(paid_paise>details.total_paise)throw new Error('Advance exceeds the proforma total');
  const issued_on=hotelBusinessDate();
  return {...details,kind:'direct',issued_on,
    number:'PF-'+issued_on.replaceAll('-','')+'-'+randomBytes(5).toString('hex').toUpperCase(),
    business:getBusinessSettings(db),logo_asset_id:getActiveLogoId(db),terms:FIXED_TERMS,
    paid_paise,due_paise:details.total_paise-paid_paise};
}

export function createProforma(db,bookingId,input={}){
  if(!Number.isSafeInteger(bookingId)||bookingId<1)throw new Error('Invalid booking ID');
  return db.transaction(()=>{
    const existing=db.prepare("SELECT * FROM invoices WHERE booking_id=? AND kind='proforma'").get(bookingId);
    if(existing)return {...existing,snapshot:JSON.parse(existing.snapshot),already_existed:true};
    const booking=db.prepare(`
      SELECT b.*,r.name AS room_name,
      ${NET_PAYMENTS_SQL} AS paid_paise
      FROM bookings b LEFT JOIN rooms r ON r.id=b.room_id WHERE b.id=?
    `).get(bookingId);
    if(!booking)throw new Error('Booking not found');
    if(booking.status==='cancelled')throw new Error('Cannot invoice a cancelled booking');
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
  })();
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
function draftNumber(value,max){
  if(value==null||value==='')return '';
  if(max){
    if(!['number','string'].includes(typeof value)||!/^\d{1,3}$/.test(value)||Number(value)<1||Number(value)>max)
      throw new Error('Check the number of rooms and nights');
  }else if(String(value).length>20||toPaise(value)>1e11)throw new Error('Amount is too high');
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
      return {description:draftText(line.description,200),rooms:draftNumber(line.rooms,7),
        nights:draftNumber(line.nights,366),rate:draftNumber(line.rate)};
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
export function saveDirectDraft(db,input){
  const body=JSON.stringify(draftBody(input?.body));
  const {id,version}=input;
  if(id==null&&version==null)
    return decodeDraft(db.prepare('INSERT INTO direct_proforma_drafts(body) VALUES(?) RETURNING id,version,body').get(body));
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(version)||version<1)
    throw new Error('Draft ID and version required to update an existing draft');
  // Compare and update in one statement so another device cannot silently overwrite this draft.
  return decodeDraft(db.prepare(`UPDATE direct_proforma_drafts
    SET body=?,version=version+1,updated_at=datetime('now')
    WHERE id=? AND version=? RETURNING id,version,body`).get(body,id,version));
}
