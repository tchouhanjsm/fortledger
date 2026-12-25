import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createRestaurantBill,importMenuCsv,listMenu} from '../src/restaurant.js';

const db=openDatabase(':memory:');
const id=Number(db.prepare(`INSERT INTO bookings(guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
  VALUES('Synthetic Folio','2027-06-01','2027-06-02',1,'Unassigned',450000,'checked_in')`).run().lastInsertRowid);
importMenuCsv(db,'name,category,price,tax_rate\nDinner,Food,1500,0');
const addFood=()=>createRestaurantBill(db,{booking_id:id,payment_method:'room',items:[{menu_item_id:listMenu(db)[0].id,quantity:1}]});
const server=createApp(db).listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  const context=await browser.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  const confirms=[];
  page.on('dialog',async dialog=>{confirms.push(dialog.message());await dialog.accept();});
  await page.goto('http://127.0.0.1:'+server.address().port+'/#bookings');
  await page.getByRole('button',{name:'Guest folio',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-summary').textContent.includes('₹4,500.00'));
  await page.selectOption('#folio-accommodation-method','upi');
  await page.selectOption('#folio-method','cash');
  const bill=addFood();
  const firstRequests=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/folio/settle-combined'))firstRequests.push(r.postDataJSON());});
  await page.click('#folio-combined');
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('No settlement recorded'));
  assert.match(confirms[0],/Accommodation: ₹4,500.00 via UPI/);
  assert.match(confirms[0],/Restaurant: ₹0.00 via CASH/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,0);
  await page.waitForFunction(()=>document.querySelector('#folio-summary').textContent.includes('₹6,000.00'));
  // Simulate a response lost *after* the server committed the reviewed split.
  await page.route('**/folio/settle-combined',async route=>{
    const saved=await route.fetch();assert.equal(saved.status(),201);
    await route.abort();
  },{times:1});
  await page.click('#folio-combined');
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Payment outcome not confirmed'));
  assert.equal(firstRequests[0].request_id,firstRequests[1].request_id,'A fresh review after stale split keeps the original opaque reference');
  assert.match(confirms[1],/Restaurant: ₹1,500.00 via CASH/);
  assert.match(confirms[1],new RegExp('Food bill #'+bill.id+': ₹1,500.00'));
  // Reopening and changing visible methods must not change the prior request.
  await page.click('#close-folio');
  await page.getByRole('button',{name:'Guest folio',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-combined').textContent.includes('Recover original'));
  await page.selectOption('#folio-accommodation-method','card');
  await page.click('#folio-combined');
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Original combined settlement recovered'));
  assert.match(confirms[2],/Accommodation: ₹4,500.00 via UPI/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,1);
  assert.equal(db.prepare('SELECT method FROM payments').get().method,'upi');
  // A lost response followed by a closed tab must remain discoverable in
  // Receive money even at zero due. The recovery check performs no POST.
  addFood();
  const dashboard='http://127.0.0.1:'+server.address().port+'/#dashboard';
  const till=await context.newPage();
  till.setDefaultTimeout(10000);
  till.on('dialog',d=>d.accept());
  await till.goto(dashboard);
  await till.click('#desk-receive');
  await till.getByRole('button',{name:'Review / settle folio'}).click();
  let submitted;
  await till.route('**/folio/settle-combined',async route=>{
    submitted=route.request().postDataJSON().request_id;
    assert.equal((await route.fetch()).status(),201);
    await route.abort();
  },{times:1});
  await till.click('#folio-combined');
  await till.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Payment outcome not confirmed'));
  const stored=await till.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('fortledger.combined.pending.')));
  assert.deepEqual(stored,[['fortledger.combined.pending.0.'+id,submitted]]);
  await till.close();
  await page.goto(dashboard);
  await page.reload();
  let writes=0;
  page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/folio/'))writes++;});
  await page.click('#desk-receive');
  await page.getByRole('button',{name:'Recover settlement'}).click();
  await page.getByRole('button',{name:'Check original settlement'}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Original combined settlement recovered'));
  assert.match(await page.textContent('#folio-message'),/Food ₹1,500.00/);
  assert.equal(writes,0);
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),stored[0][0]),null);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM payments').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,2);

  // No commit occurred. Keep the same ID through a read-only lookup and
  // require an explicit new confirmation before the first successful write.
  addFood();
  await page.goto(dashboard);await page.reload();
  await page.click('#desk-receive');
  await page.getByRole('button',{name:'Review / settle folio'}).click();
  await page.route('**/folio/settle-combined',async route=>{
    submitted=route.request().postDataJSON().request_id;
    await route.abort();
  },{times:1});
  await page.click('#folio-combined');
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Payment outcome not confirmed'));
  await page.goto(dashboard);await page.reload();
  await page.click('#desk-receive');
  await page.getByRole('button',{name:'Recover settlement'}).click();
  await page.getByRole('button',{name:'Check original settlement'}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('No matching receipt'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,2);
  await page.click('#folio-combined');
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Combined payment saved'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM folio_settlement_requests WHERE request_id=?').get(submitted).n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,3);
  const mixedId=Number(db.prepare(`INSERT INTO bookings(guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
    VALUES('Mixed partial folio','2027-09-01','2027-09-02',1,'Unassigned',450000,'checked_in')`).run().lastInsertRowid);
  createRestaurantBill(db,{booking_id:mixedId,payment_method:'room',items:[{menu_item_id:listMenu(db)[0].id,quantity:1}]});
  await page.goto(dashboard);await page.reload();await page.click('#desk-receive');
  const mixed=page.locator('#booking-list .booking-row').filter({hasText:'Mixed partial folio'});
  await mixed.waitFor();
  assert.match(await mixed.innerText(),/Total due ₹6,000.00/);
  await mixed.locator('summary').click();
  await mixed.getByRole('button',{name:'+ Room payment',exact:true}).click();
  await page.fill('#booking-payment-form [name=amount]','1000');
  await page.selectOption('#booking-payment-form [name=method]','cash');
  await page.click('#payment-submit');
  await page.locator('#booking-payment-dialog').waitFor({state:'hidden'});
  assert.equal(db.prepare('SELECT SUM(amount_paise) n FROM payments WHERE booking_id=?').get(mixedId).n,100000);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,3);
  await page.goto(dashboard);await page.reload();await page.click('#desk-receive');await mixed.waitFor();
  assert.match(await mixed.innerText(),/Total due ₹5,000.00/);
  assert.match(await mixed.innerText(),/Room due ₹3,500.00/);
  assert.match(await mixed.innerText(),/Food due ₹1,500.00/);
  await mixed.getByRole('button',{name:'Review / settle folio'}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-summary').textContent.includes('₹5,000.00'));
  await page.getByRole('button',{name:'Settle separately',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#folio-message').textContent.includes('Separate food payment saved'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,4);
  assert.equal(db.prepare('SELECT SUM(amount_paise) n FROM payments WHERE booking_id=?').get(mixedId).n,100000);
  console.log('PASS: reviewed folio rejects stale split and recovers original committed payment');
}finally{
  await browser?.close();server.close();db.close();
}
