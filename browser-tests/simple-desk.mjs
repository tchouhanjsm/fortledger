import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';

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
  const [pdf]=await Promise.all([page.waitForEvent('download'),form.locator('[type=submit]').click()]);
  assert.match(pdf.suggestedFilename(),/^PF-.*-proforma\.pdf$/);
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
  assert.deepEqual(errors,[]);
  console.log('PASS: daily desk shortcuts and repeat voucher printing');
}finally{
  await browser?.close();server.close();db.close();
}
