// Shared pure financial validation: usable unchanged in browser and server.
export function toPaise(rupees) {
  // Parse decimal money as text, not a floating-point multiplication.
  // Never silently round half-paise values or accept scientific notation.
  if (typeof rupees !== 'number' && typeof rupees !== 'string') {
    throw new Error('Amount must be a non-negative number with up to 2 decimal places');
  }
  if (typeof rupees === 'number' && !Number.isFinite(rupees)) {
    throw new Error('Amount must be a non-negative number with up to 2 decimal places');
  }
  const value = String(rupees).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw new Error('Amount must be a non-negative number with up to 2 decimal places');
  }
  const [whole, decimals = ''] = value.split('.');
  const paise = BigInt(whole) * 100n + BigInt(decimals.padEnd(2, '0') || '0');
  if (paise > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Amount exceeds safe financial range');
  }
  return Number(paise);
}

export function nightsBetween(checkin, checkout) {
  const pattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!pattern.test(checkin) || !pattern.test(checkout)) throw new Error('Use YYYY-MM-DD dates');
  const start = Date.parse(checkin + 'T00:00:00Z');
  const end = Date.parse(checkout + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) ||
      new Date(start).toISOString().slice(0, 10) !== checkin ||
      new Date(end).toISOString().slice(0, 10) !== checkout) throw new Error('Invalid dates');
  const nights = (end - start) / 86400000;
  if (!Number.isInteger(nights) || nights < 1) throw new Error('Checkout must be after check-in');
  return nights;
}

function textField(value,name,max=200) {
  if(typeof value!=='string'||!value.trim()||value.trim().length>max) throw new Error(name+' is required (max '+max+' characters)');
  return value.trim();
}
function optionalText(value,max=400){
  if(value===undefined||value===null)return '';
  if(typeof value!=='string'||value.length>max)throw new Error('Text is too long or invalid');
  return value.trim();
}
function count(value,name,max=1000){
  if(!['number','string'].includes(typeof value)||!/^\d{1,3}$/.test(String(value))||!Number.isSafeInteger(Number(value))||Number(value)<1||Number(value)>max)throw new Error('Invalid '+name);
  return Number(value);
}
export function invoiceQuantity(value,field){return count(value,field==='rooms'?'room quantity':'night quantity',field==='rooms'?7:366);}
export function normalizeInvoiceInput(body,booking){
  if(!body||typeof body!=='object'||Array.isArray(body))throw new Error('Invalid invoice');
  const guest_name=textField(body.guest_name??booking.guest_name,'Guest/group name',150);
  const bill_to=textField(body.bill_to??(booking.company_name||booking.guest_name),'Bill to',150);
  const bill_to_address=optionalText(body.bill_to_address,500);
  const checkin=booking.checkin,checkout=booking.checkout;
  const stayNights=nightsBetween(checkin,checkout);
  const defaultDescription=(booking.room_name||booking.category)+' - '+booking.meal_plan+' basis';
  const rawLines=body.lines??[{description:defaultDescription,rooms:booking.rooms_count,nights:nightsBetween(checkin,checkout),rate:booking.nightly_rate_paise/100}];
  if(!Array.isArray(rawLines)||rawLines.length<1||rawLines.length>20)throw new Error('Add 1 to 20 accommodation lines');
  const lines=rawLines.map((line,i)=>{
    if(!line||typeof line!=='object'||Array.isArray(line))throw new Error('Invalid line '+(i+1));
    const description=textField(line.description,'Accommodation description',200);
    const rooms=count(line.rooms,'room quantity',7);
    const nights=count(line.nights,'night quantity',366);
    if(nights>stayNights)throw new Error('Line nights exceed the stay dates');
    if(booking.rooms_count!=null&&rooms>booking.rooms_count)throw new Error('Line rooms exceed the booked room count');
    let rate_paise;
    try{rate_paise=toPaise(line.rate);}catch(error){throw new Error('Line '+(i+1)+' rate: '+error.message);}
    const total_paise=rooms*nights*rate_paise;
    if(!Number.isSafeInteger(total_paise)||total_paise>1e11)throw new Error('Line amount is too high');
    return {description,rooms,nights,rate_paise,total_paise};
  });
  const total_paise=lines.reduce((sum,line)=>sum+line.total_paise,0);
  if(!Number.isSafeInteger(total_paise)||total_paise>1e11)throw new Error('Invoice amount is too high');
  const taxable_paise=Math.round(total_paise*100/105),gst_paise=total_paise-taxable_paise;
  return {guest_name,bill_to,bill_to_address,checkin,checkout,lines,
    total_paise,taxable_paise,gst_paise,tax_rate:5};
}

// Same complete-input validation is used by the preview and PDF generator.
export function normalizeDirectInvoiceInput(input){
  if(!Array.isArray(input?.lines)||typeof input.checkin!=='string'||typeof input.checkout!=='string')
    throw new Error('Enter stay dates and accommodation lines');
  const nights=nightsBetween(input.checkin,input.checkout);
  if(nights>366)throw new Error('Stay exceeds 366 nights');
  const details=normalizeInvoiceInput({...input,bill_to:input.bill_to||input.guest_name},
    {guest_name:input.guest_name,checkin:input.checkin,checkout:input.checkout});
  if(details.total_paise===0)throw new Error('Enter a positive room rate');
  if(details.lines.some(line=>line.nights>nights))throw new Error('Line nights exceed the stay dates');
  let paid_paise;
  try{paid_paise=toPaise(input.advance===''?0:input.advance??0);}
  catch(error){throw new Error('Stated advance: '+error.message);}
  if(paid_paise>details.total_paise)throw new Error('Advance exceeds the proforma total');
  return {...details,paid_paise,due_paise:details.total_paise-paid_paise};
}
