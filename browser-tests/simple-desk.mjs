import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {importMenuCsv,listMenu,createRestaurantBill} from '../src/restaurant.js';

const db=openDatabase(':memory:');
const server=createApp(db).listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  const page=await browser.newPage({viewport:{width:360,height:800}});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const home='http://127.0.0.1:'+server.address().port+'/#dashboard';
  await page.goto(home);
  await page.waitForFunction(()=>Boolean(document.querySelector('#expense-form [name=business_date]').value));
  await page.locator('#desk-pay').click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'expense-amount');
  await page.selectOption('#expense-form [name=department]','restaurant');
  await page.fill('#expense-amount','850');
  await page.fill('#expense-form [name=payee]','Example <vendor>');
  await page.fill('#expense-form [name=note]','Vegetables');
  await page.click('#expense-form button[type=submit]');
  await page.waitForSelector('#expense-message .voucher-print');
  await page.evaluate(()=>{window.print=()=>{};});
  for(const target of ['#expense-message','#expense-list']){
    await page.click(target+' .voucher-print');
    await page.emulateMedia({media:'print'});
    assert.equal(await page.isVisible('main'),false);
    const slip=await page.innerText('#payment-voucher');
    assert.match(slip,/PV-\d{4}-0001/);
    assert.match(slip,/Example <vendor>/);
    assert.match(slip,/850\.00/);
    assert.match(slip,/Vegetables/);
    await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
    await page.emulateMedia({media:'screen'});
    assert.equal(await page.isVisible('#payment-voucher'),false);
  }
  assert.equal(db.prepare('SELECT SUM(amount_paise) AS total FROM expenses').get().total,85000);
  await page.waitForFunction(()=>document.querySelector('#home-cash-change').textContent==='-₹850.00');
  await page.waitForFunction(()=>document.querySelector('#vendor-names').options.length===1);
  await page.fill('#expense-form [name=payee]','example <vendor>');
  await page.click('#vendor-title');
  await page.waitForSelector('#vendor-entries .voucher-print');
  assert.match(await page.innerText('#vendor-entries'),/Total paid ₹850.00/);
  await page.click('#vendor-entries .voucher-print');
  assert.match(await page.textContent('#payment-voucher'),/PV-\d{4}-0001/);
  await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
  await page.fill('#expense-form [name=payee]','');
  assert.equal(await page.isVisible('#vendor-history'),false);
  assert.equal(db.prepare('SELECT count(*) n FROM expenses').get().n,1);
  await page.selectOption('#expense-form [name=department]','hotel');
  await page.fill('#expense-amount','100');
  await page.selectOption('#expense-form [name=method]','upi');
  await page.click('#expense-form button[type=submit]');
  await page.waitForFunction(()=>document.querySelector('#home-collections-note').textContent.includes('-₹950.00'));
  assert.equal(await page.innerText('#home-cash-change'),'-₹850.00');
  await page.click('#home-cashbook summary');
  await page.waitForFunction(()=>document.querySelectorAll('.cashbook-row').length===2);
  assert.match(await page.innerText('#cashbook-status'),/Change -₹950.00/);
  await page.selectOption('#cashbook-department','hotel');
  await page.waitForFunction(()=>document.querySelector('#cashbook-status').textContent.includes('Change -₹100.00'));
  await page.selectOption('#cashbook-department','');
  await page.selectOption('#cashbook-method','cash');
  await page.waitForFunction(()=>document.querySelectorAll('.cashbook-row').length===1);
  assert.match(await page.innerText('#cashbook-status'),/Change -₹850.00/);
  assert.match(await page.innerText('#cashbook-rows'),/PV-\d{4}-0001/);
  await page.click('#desk-invoice');
  const form=page.locator('#invoice-form');
  for(const [key,value] of Object.entries({guest_name:'Synthetic',checkin:'2027-12-01',checkout:'2027-12-03',
    description:'Heritage CP',rate:'4500',advance:'4500'}))await form.locator('[name='+key+']').fill(value);
  assert.equal(await form.locator('[name=nights]').inputValue(),'2');
  assert.match(await form.innerText(),/Due ₹4,500.00/);
  const downloadButton=form.locator('[type=submit]');
  for(const [field,value,reason] of [
    ['nights','3','Line nights exceed the stay dates'],
    ['nights','1',''], // Shorter group stays remain valid.
    ['advance','4500.01','Advance exceeds the proforma total'],
    ['advance','4500',''],
    ['rate','0','Enter a positive room rate'],
    ['rate','4500',''],
    ['nights','2','']
  ]){
    await form.locator('[name='+field+']').fill(value);
    assert.equal(await downloadButton.isDisabled(),Boolean(reason));
    if(reason)assert.ok((await form.innerText()).includes(reason));
    assert.equal(await form.locator('#draft-save').isEnabled(),true);
  }
  await page.click('#proforma-preview summary');
  const paper=page.locator('#proforma-paper');
  assert.match(await paper.innerText(),/Heritage CP/);
  assert.match(await paper.innerText(),/₹428\.57/);
  await form.locator('[name=rate]').fill('4500.25');
  assert.match(await paper.innerText(),/₹4,500\.50/);
  await form.locator('[name=rate]').fill('4500');
  assert.equal(db.prepare('SELECT count(*) n FROM direct_proforma_drafts').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM invoices').get().n,0);
  const [pdf]=await Promise.all([page.waitForEvent('download'),form.locator('[type=submit]').click()]);
  assert.match(pdf.suggestedFilename(),/^PF-.*-proforma\.pdf$/);
  const pdfBytes=await readFile(await pdf.path());
  assert.equal(pdfBytes.subarray(0,5).toString(),'%PDF-');
  assert.equal((pdfBytes.toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length,1);
  assert.equal(await form.isVisible(),true);
  assert.equal(db.prepare('SELECT count(*) n FROM bookings').get().n,0);
  await page.click('#draft-save');
  await page.waitForSelector('#draft-status:not(:empty)');
  await page.click('#cancel-invoice');
  await page.goto(home.replace('dashboard','invoices'));
  await page.reload();
  await page.click('#draft-open');
  await form.waitFor();
  assert.equal(await form.locator('[name=advance]').inputValue(),'4500');
  await form.locator('[name=guest_name]').fill('Edited draft');
  await page.click('#draft-save');
  await page.waitForSelector('#draft-status:not(:empty)');
  await page.click('#cancel-invoice');
  await page.click('#draft-copy');
  await form.waitFor();
  assert.equal(await form.locator('[name=guest_name]').inputValue(),'Edited draft');
  assert.equal(await form.locator('[name=advance]').inputValue(),'');
  await page.click('#draft-save');
  await page.waitForSelector('#draft-status:not(:empty)');
  await page.click('#cancel-invoice');
  assert.equal(db.prepare('SELECT count(*) n FROM direct_proforma_drafts').get().n,2);
  assert.equal(db.prepare('SELECT count(*) n FROM payments').get().n,0);
  for(const [id,focus] of [['receive','bookings'],['food','menu-search']]){
    await page.goto(home);
    await page.click('#desk-'+id);
    await page.waitForFunction(id=>document.activeElement.id===id,focus);
    if(id==='receive')assert.equal(await page.inputValue('#booking-work-filter'),'outstanding');
  }
  importMenuCsv(db,'name,category,price,tax_rate\nDinner,Food,750,0');
  const foodOnlyBookingId=Number(db.prepare(`INSERT INTO bookings(guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
    VALUES('Food only balance','2026-12-01','2026-12-02',1,'Unassigned',450000,'checked_in')`).run().lastInsertRowid);
  db.prepare("INSERT INTO payments(booking_id,amount_paise,method) VALUES(?,450000,'cash')").run(foodOnlyBookingId);
  createRestaurantBill(db,{payment_method:'room',booking_id:foodOnlyBookingId,items:[{menu_item_id:listMenu(db)[0].id,quantity:2}]});
  db.prepare("UPDATE bookings SET status='checked_out' WHERE id=?").run(foodOnlyBookingId);
  await page.goto(home);await page.reload();await page.click('#desk-receive');
  const foodOnly=page.locator('#booking-list .booking-row').filter({hasText:'Food only balance'});
  await foodOnly.waitFor();
  assert.equal(await foodOnly.getByRole('button',{name:/^\+ (Room payment|Payment)$/}).count(),0);
  assert.match(await foodOnly.innerText(),/Room due ₹0.00/);
  assert.match(await foodOnly.innerText(),/Food due ₹1,500.00/);
  await foodOnly.getByRole('button',{name:'Review / settle folio'}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-summary').textContent.includes('Combined due ₹1,500.00'));
  await page.click('#close-folio');
  await page.goto(home);
  // Server commits, but the browser loses the response. Reload, re-enter the
  // equivalent amount representation, and recover the original voucher.
  await page.click('#desk-pay');
  let lost=false;
  await page.route('**/api/finance/expenses',async route=>{
    if(route.request().method()!=='POST'||lost)return route.continue();
    lost=true;
    const saved=await route.fetch();
    assert.equal(saved.status(),201);
    await route.abort();
  });
  const expenses=page.locator('#expense-form');
  await expenses.locator('[name=amount]').fill('950');
  await expenses.locator('[name=payee]').fill('Retry test');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('outcome not confirmed'));
  const expenseCount=db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n;
  assert.equal(lost,true);
  assert.equal(await page.locator('#expense-recover').isVisible(),true);
  await page.reload();
  await page.click('#desk-pay');
  await expenses.locator('[name=amount]').fill('950.00');
  await expenses.locator('[name=payee]').fill('Retry test');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('Previous expense recovered'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,expenseCount);
  await page.locator('#expense-recover').waitFor({state:'hidden'});
  assert.equal(await page.locator('#expense-message .voucher-print').count(),1);
  assert.equal(await expenses.locator('[name=amount]').inputValue(),'');
  await expenses.locator('[name=amount]').fill('950.00');
  await expenses.locator('[name=payee]').fill('Retry test');
  let warning='';
  page.once('dialog',dialog=>{warning=dialog.message();return dialog.dismiss();});
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('No new entry submitted'));
  assert.match(warning,/PV-.*950.*Retry test/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM expenses').get().n,expenseCount);
  assert.equal(await expenses.locator('[name=amount]').inputValue(),'950.00');
  page.once('dialog',dialog=>dialog.accept());
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('Expense saved.'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,expenseCount+1);
  // A failure before commit also keeps the request reference. Lookup is
  // read-only; edited details require a fresh human confirmation and retry.
  let unsavedRequest;
  await page.unroute('**/api/finance/expenses');
  await page.route('**/api/finance/expenses',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const details=route.request().postDataJSON();
    if(!unsavedRequest){unsavedRequest=details.request_id;return route.abort();}
    assert.equal(details.request_id,unsavedRequest);
    return route.continue();
  });
  await expenses.locator('[name=amount]').fill('600');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('outcome not confirmed'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,expenseCount+1);
  await page.click('#expense-recover');
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('No saved expense'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,expenseCount+1);
  await expenses.locator('[name=amount]').fill('650');
  page.once('dialog',dialog=>dialog.dismiss());
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>!document.querySelector('#expense-form button[type=submit]').disabled);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,expenseCount+1);
  page.once('dialog',dialog=>dialog.accept());
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('Expense saved.'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,expenseCount+2);
  assert.equal(db.prepare('SELECT amount_paise FROM expenses WHERE request_id=?').get(unsavedRequest).amount_paise,65000);

  // Recovering an old request must not silently erase a different new draft.
  await page.waitForFunction(()=>!document.querySelector('#expense-form button[type=submit]').disabled);
  await page.unroute('**/api/finance/expenses');
  let lostOldExpense=false;
  await page.route('**/api/finance/expenses',async route=>{
    if(route.request().method()!=='POST'||lostOldExpense)return route.continue();
    lostOldExpense=true;
    assert.equal((await route.fetch()).status(),201);
    await route.abort();
  });
  await expenses.locator('[name=amount]').fill('710');
  await expenses.locator('[name=payee]').fill('Old expense');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('outcome not confirmed'));
  const oldExpenseCount=db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n;
  await page.reload();
  await page.click('#desk-pay');
  await expenses.locator('[name=amount]').fill('820');
  await expenses.locator('[name=payee]').fill('New vendor');
  await expenses.locator('[name=note]').fill('New delivery');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('Your current draft was retained'));
  await page.locator('#expense-recover').waitFor({state:'hidden'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,oldExpenseCount);
  assert.equal(await expenses.locator('[name=amount]').inputValue(),'820');
  assert.equal(await expenses.locator('[name=payee]').inputValue(),'New vendor');
  assert.equal(await expenses.locator('[name=note]').inputValue(),'New delivery');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('Expense saved.'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,oldExpenseCount+1);
  assert.equal(db.prepare("SELECT amount_paise FROM expenses WHERE payee='New vendor'").get().amount_paise,82000);

  // Same lost-acknowledgment failure on direct accommodation collection.
  const created=await page.request.post(home.split('/#')[0]+'/api/bookings',{data:{
    guest_name:'Payment recovery guest',checkin:'2027-01-12',checkout:'2027-01-13',
    rooms_count:1,category:'Unassigned',meal_plan:'CP',nightly_rate:4500,amount_paid:0
  }});
  assert.equal(created.status(),201);
  const bookingId=(await created.json()).id;
  await page.goto(home.replace('#dashboard','#bookings'));
  await page.reload();
  await page.selectOption('#booking-work-filter','all');
  await page.selectOption('#booking-status-filter','all');
  const bookingRow=page.locator('.booking-row').filter({hasText:'Payment recovery guest'});
  await bookingRow.getByRole('button',{name:'+ Payment'}).click();
  const paymentForm=page.locator('#booking-payment-form');
  let lostPayment=false;
  const paymentPattern='**/api/bookings/'+bookingId+'/payments';
  await page.route(paymentPattern,async route=>{
    if(route.request().method()!=='POST'||lostPayment)return route.continue();
    lostPayment=true;
    assert.equal((await route.fetch()).status(),201);await route.abort();
  });
  await paymentForm.locator('[name=amount]').fill('950');
  await paymentForm.locator('[name=method]').selectOption('upi');
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#payment-submit');
  await page.waitForFunction(()=>document.querySelector('#payment-message').textContent.includes('could not be confirmed'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,1);
  await page.click('#payment-cancel');
  await page.reload();
  await page.selectOption('#booking-work-filter','all');
  await page.selectOption('#booking-status-filter','all');
  await bookingRow.getByRole('button',{name:'Recover payment'}).click();
  await paymentForm.locator('[name=amount]').fill('950.00');
  await paymentForm.locator('[name=method]').selectOption('upi');
  await page.click('#payment-submit');
  await page.waitForFunction(()=>document.querySelector('#payment-message').textContent.includes('No new payment recorded.'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,1);
  await page.locator('#payment-recover').waitFor({state:'hidden'});
  assert.equal(await paymentForm.locator('[name=amount]').inputValue(),'');
  // A legitimate subsequent payment with identical amount is a new intent.
  await paymentForm.locator('[name=amount]').fill('950.00');
  await paymentForm.locator('[name=method]').selectOption('upi');
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#payment-submit');
  await page.locator('#booking-payment-dialog').waitFor({state:'hidden'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,2);
  // A distinct incoming payment draft survives recovering an old payment.
  await bookingRow.getByRole('button',{name:'+ Payment'}).click();
  lostPayment=false;
  await paymentForm.locator('[name=amount]').fill('550');
  await paymentForm.locator('[name=method]').selectOption('upi');
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#payment-submit');
  await page.waitForFunction(()=>document.querySelector('#payment-message').textContent.includes('could not be confirmed'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,3);
  await page.click('#payment-cancel');
  await page.reload();
  await page.selectOption('#booking-work-filter','all');
  await page.selectOption('#booking-status-filter','all');
  await bookingRow.getByRole('button',{name:'Recover payment'}).click();
  await paymentForm.locator('[name=amount]').fill('650');
  await paymentForm.locator('[name=method]').selectOption('cash');
  await page.click('#payment-submit');
  await page.waitForFunction(()=>document.querySelector('#payment-message').textContent.includes('Your current draft was retained'));
  await page.locator('#payment-recover').waitFor({state:'hidden'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,3);
  assert.equal(await paymentForm.locator('[name=amount]').inputValue(),'650');
  assert.equal(await paymentForm.locator('[name=method]').inputValue(),'cash');
  page.once('dialog',dialog=>dialog.accept());
  await page.click('#payment-submit');
  await page.locator('#booking-payment-dialog').waitFor({state:'hidden'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,4);
  assert.equal(db.prepare("SELECT amount_paise FROM payments WHERE booking_id=? AND method='cash'").get(bookingId).amount_paise,65000);
  // Unsupported browsers can still look up receipts but cannot start a new
  // application-managed payment/expense without the cross-tab locking guard.
  await page.addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined,configurable:true}));
  await page.reload();
  await page.selectOption('#booking-work-filter','all');
  await page.selectOption('#booking-status-filter','all');
  await bookingRow.getByRole('button',{name:'+ Payment'}).click();
  await paymentForm.locator('[name=amount]').fill('20');
  await paymentForm.locator('[name=method]').selectOption('upi');
  await page.click('#payment-submit');
  await page.waitForFunction(()=>document.querySelector('#payment-message').textContent.includes('current supported browser'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE booking_id=?').get(bookingId).n,4);
  await page.click('#payment-cancel');
  await page.goto(home);
  await page.click('#desk-pay');
  const beforeUnsupported=db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n;
  await expenses.locator('[name=amount]').fill('25');
  await expenses.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('current supported browser'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n,beforeUnsupported);
  await page.goto(home);
  await page.setViewportSize({width:1280,height:850});
  await page.click('#desk-invoice');
  assert.ok(await paper.isVisible());
  assert.ok((await paper.boundingBox()).x>(await form.locator('[name=checkin]').boundingBox()).x);
  assert.ok(await page.locator('#invoice-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.deepEqual(errors,[]);
  console.log('PASS: daily desk shortcuts and repeat voucher printing');
}finally{
  await browser?.close();server.close();db.close();
}
