import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {createRestaurantBill,importMenuCsv,listMenu} from '../src/restaurant.js';

export async function runRestaurantBusinessDate(browser){
  const db=openDatabase(':memory:');
  let host='2027-01-01';
  const password='synthetic-restaurant-date-password-123';
  for(const role of ['manager','cashier'])
    createStaff(db,{username:'month-'+role,display_name:role,role,password});
  importMenuCsv(db,'name,category,price,tax_rate\nSynthetic meal,Food,100,5');
  const item=listMenu(db)[0];
  // Place only disposable fixture receipts immediately on either side of IST
  // year/month midnight. A newly created room charge is not cash collected.
  for(const [quantity,time,method] of [[2,'2026-12-31 18:29:59','cash'],[3,'2026-12-31 18:30:00','cash'],[1,'2026-12-31 18:30:01','room']]){
    const bill=createRestaurantBill(db,{payment_method:method,
      ...(method==='room'?{manual_room:'Synthetic room',manual_guest:'Synthetic unmatched'}:{}),
      items:[{menu_item_id:item.id,quantity}]});
    db.prepare('UPDATE restaurant_bills SET created_at=? WHERE id=?').run(time,bill.id);
  }
  const server=createApp(db,{businessDate:()=>host,authRecord:createPasswordRecord(password)}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const contexts=[];
  try{
    async function login(username,viewport={width:1440,height:900}){
      const context=await browser.newContext({viewport});contexts.push(context);
      const login=await context.request.post(base+'/api/auth/login',{data:{username,password}});
      assert.equal(login.status(),200);return context;
    }
    const owner=await login('owner'),manager=await login('month-manager',{width:390,height:844});
    const cashier=await login('month-cashier');
    assert.equal((await cashier.request.get(base+'/api/finance/restaurant/reconciliation.csv?date='+host)).status(),403);
    const pages=[];
    for(const context of [owner,manager]){
      const page=await context.newPage();pages.push(page);
      await page.clock.install({time:new Date('2026-12-31T18:29:59Z')});
      await page.goto(base+'/#restaurant-admin');
      await page.locator('#restaurant-admin').waitFor();
      await page.locator('#restaurant-reconciliation-section summary').click();
      await page.waitForFunction(()=>document.querySelector('#restaurant-reconciliation-date').value==='2027-01-01');
      assert.equal(await page.locator('#restaurant-today-bills').innerText(),'2');
      assert.equal(await page.locator('#restaurant-today-collected').innerText(),'₹300.00');
      assert.equal(await page.locator('#restaurant-room-unpaid').innerText(),'1');
      assert.equal(await page.locator('#restaurant-room-unmatched').innerText(),'1');
    }
    async function exported(page,day,received){
      const [download]=await Promise.all([page.waitForEvent('download'),page.click('#restaurant-reconciliation-download')]);
      assert.equal(download.suggestedFilename(),'fortledger-restaurant-'+day+'.csv');
      const csv=await readFile(await download.path(),'utf8');
      const rows=csv.trim().split(/\r?\n/).slice(1).map(row=>row.split(',').map(cell=>cell.replace(/^"|"$/g,'')));
      assert.ok(rows.length);
      assert.ok(rows.every(row=>row[0]===day));
      assert.equal(rows.reduce((total,row)=>total+Math.round(Number(row[6])*100),0),received);
    }
    await exported(pages[0],host,30000);
    // Separate authenticated cashier records a normal paid bill. Refresh the
    // management snapshot without reloading reservation or receipt history.
    const saved=await cashier.request.post(base+'/api/restaurant/bills',{data:{request_id:randomUUID(),
      payment_method:'upi',items:[{menu_item_id:item.id,quantity:1,unit_price_paise:item.price_paise,tax_rate:item.tax_rate}]}});
    assert.equal(saved.status(),201);
    db.prepare('UPDATE restaurant_bills SET created_at=? WHERE id=?').run('2026-12-31 18:30:02',(await saved.json()).id);
    for(const page of pages){
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(()=>document.querySelector('#restaurant-today-collected').textContent==='₹400.00');
      assert.equal(await page.locator('#restaurant-today-bills').innerText(),'3');
    }
    await exported(pages[1],host,40000);
    const [a,b]=pages;
    await a.locator('#restaurant-reconciliation-date').fill('2026-12-31');
    host='2027-01-02';
    for(const page of pages){
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(()=>document.querySelector('#restaurant-today-collected').textContent==='₹0.00');
      assert.equal(await page.locator('#restaurant-today-bills').innerText(),'0');
      assert.equal(await page.locator('#restaurant-room-unpaid').innerText(),'1');
      assert.equal(await page.locator('#restaurant-room-unmatched').innerText(),'1');
    }
    assert.equal(await a.locator('#restaurant-reconciliation-date').inputValue(),'2026-12-31','Explicit historic selection is retained');
    assert.equal(await b.locator('#restaurant-reconciliation-date').inputValue(),'2027-01-02','Untouched default follows host business date');
    await exported(a,'2026-12-31',20000);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_bills').get().n,4,'All exports are read-only');
    console.log('PASS: Restaurant Management server business date, cross-cashier receipts, original historical CSV selection and exact CSV values');
  }finally{
    await Promise.all(contexts.map(c=>c.close()));
    await new Promise(resolve=>server.close(resolve));db.close();
  }
}
if(process.argv[1]?.endsWith('restaurant-business-date.mjs')){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{await runRestaurantBusinessDate(browser);}finally{await browser.close();}
}
