import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {importMenuCsv} from '../src/restaurant.js';

export async function runCashierRecovery(browser){
  const db=openDatabase(':memory:');
  const password='synthetic-receipt-check-password';
  createStaff(db,{username:'till',display_name:'Synthetic till',role:'cashier',password});
  importMenuCsv(db,'name,category,price,tax_rate\nTea,Drinks,80,5');
  for(const room of [1,2]){
    const booking=db.prepare(`INSERT INTO bookings
      (guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status)
      VALUES ('Same name','2027-01-01','2027-01-02',1,'Heritage',450000,'checked_in')`).run();
    db.prepare('INSERT INTO booking_room_allocations(booking_id,room_id) VALUES(?,?)')
      .run(booking.lastInsertRowid,room);
  }
  const server=createApp(db,{authRecord:createPasswordRecord('synthetic-other-owner-password')}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width:1280,height:850}});
  context.setDefaultTimeout(7000);
  try{
    const login=await context.request.post(base+'/api/auth/login',{data:{username:'till',password}});
    assert.equal(login.status(),200);
    const page=await context.newPage();
    let release;
    const ready=new Promise(resolve=>{release=resolve;});
    await page.route('**/api/me',async route=>{await ready;await route.continue();},{times:1});
    await page.goto(base+'/#restaurant');
    assert.equal(await page.isVisible('#restaurant-history-section'),false);
    release();
    await page.waitForSelector('#restaurant');
    assert.equal(await page.isVisible('#restaurant-history-section'),false);
    const add=()=>page.getByRole('button',{name:'Add Tea to bill'}).click();
    const save=async()=>{
      await page.click('#review-restaurant-bill');
      page.once('dialog',d=>d.accept());
      await page.click('#save-restaurant-bill');
    };
    await add();
    await page.selectOption('#restaurant-method','room');
    await page.selectOption('#restaurant-guest','2');
    assert.match(await page.textContent('#restaurant-guest option:checked'),/Same name.*Room 2.*#2/);
    await save();
    await page.waitForSelector('#restaurant-saved-actions');
    assert.equal(db.prepare('SELECT booking_id FROM restaurant_bills').get().booking_id,2);
    assert.equal(await page.inputValue('#restaurant-guest'),'');
    assert.equal(await page.inputValue('#restaurant-method'),'');
    await add();
    await page.selectOption('#restaurant-method','room');
    await page.click('#review-restaurant-bill');
    assert.equal(await page.isVisible('#save-restaurant-bill'),false);
    await page.selectOption('#restaurant-method','upi');
    let submissions=0;
    await page.route('**/api/restaurant/bills',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      submissions++;
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('failed');
    });
    await page.route('**/api/restaurant/bills/request/*',route=>route.abort('failed'));
    await save();
    await page.waitForFunction(()=>document.querySelector('#restaurant-message').textContent.includes('Could not verify'));
    const refs=await page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('fortledger.restaurant.pending.')));
    assert.equal(refs.length,1);
    assert.match(refs[0][1],/^[a-f0-9-]{36}$/);
    await page.close();
    const reopened=await context.newPage();
    await reopened.goto(base+'/#restaurant');
    await reopened.click('#check-bill-save');
    await reopened.waitForSelector('#bill-recovery-note a');
    assert.match(await reopened.innerText('#bill-recovery-note'),/Bill #2 was already saved/);
    assert.equal(await reopened.evaluate(key=>localStorage.getItem(key),refs[0][0]),null);
    assert.equal(submissions,1);
    assert.equal(db.prepare('SELECT count(*) n FROM restaurant_bills').get().n,2);
    assert.equal(db.prepare('SELECT payment_method FROM restaurant_bills WHERE id=2').get().payment_method,'upi');
    // A disconnected attempt that never reached the server must retain its ID.
    const retryDraft=async()=>{
      await reopened.getByRole('button',{name:'Add Tea to bill'}).click();
      await reopened.selectOption('#restaurant-method','card');
      await reopened.click('#review-restaurant-bill');
      reopened.once('dialog',d=>d.accept());
      await reopened.click('#save-restaurant-bill');
    };
    const attempts=[];
    await reopened.route('**/api/restaurant/bills',route=>{
      if(route.request().method()==='POST'){
        attempts.push(route.request().postDataJSON().request_id);
        if(attempts.length===1)return route.abort('failed');
      }
      return route.continue();
    });
    await retryDraft();
    await reopened.waitForFunction(()=>document.querySelector('#restaurant-message').textContent.includes('not confirmed'));
    await reopened.reload();
    await reopened.click('#check-bill-save');
    await reopened.getByText(/No receipt found/).waitFor();
    await retryDraft();
    await reopened.waitForSelector('#restaurant-saved-actions');
    assert.equal(attempts.length,2);
    assert.equal(attempts[0],attempts[1]);
    assert.equal(db.prepare('SELECT count(*) n FROM restaurant_bills').get().n,3);

    // Exercise both print buttons without contacting a real printer.
    let prints=0;
    await reopened.route('**/api/printer/status',route=>route.fulfill({json:{configured:true}}));
    await reopened.route('**/api/restaurant/bills/3/print',route=>{
      prints++;
      assert.equal(route.request().postDataJSON().reprint,false);
      return route.fulfill({json:{notice:'Synthetic print sent'}});
    });
    await reopened.click('#restaurant-jump-history');
    const print=reopened.getByRole('button',{name:'LAN Print'}).first();
    await print.waitFor();
    reopened.on('dialog',d=>d.accept());
    await print.evaluate(el=>{
      el.click();
      document.querySelector('#restaurant-lan-print-last').click();
    });
    await reopened.waitForFunction(()=>!document.querySelector('#restaurant-lan-print-last').disabled);
    await reopened.waitForFunction(()=>[...document.querySelectorAll('.restaurant-print-state')]
      .some(el=>el.textContent.includes('No recorded Epson')));
    assert.equal(prints,1);
    console.log('PASS: cashier room reset, tab loss before and after commit, single print dispatch');
  }finally{
    await context.close();
    server.close();
    db.close();
  }
}
