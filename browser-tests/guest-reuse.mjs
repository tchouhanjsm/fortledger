import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createProforma} from '../src/invoices.js';

export async function guestReuse(browser){
  const db=openDatabase(':memory:');
  const add=db.prepare('INSERT INTO guest_profiles(name,company_name) VALUES(?,?)');
  for(let i=0;i<55;i++)add.run('A guest '+i,'');
  const guestId=Number(add.run('Zara Example','Test Tours').lastInsertRowid);
  db.prepare("UPDATE rooms SET category='Heritage' WHERE id=1").run();
  const server=createApp(db).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const home='http://127.0.0.1:'+server.address().port+'/';
  const context=await browser.newContext({viewport:{width:390,height:844}});
  context.setDefaultTimeout(8000);
  try{
    const booking=async day=>{
      const response=await context.request.post(home+'api/bookings',{data:{
        guest_id:guestId,guest_name:'Zara Example',company_name:'Test Tours',
        checkin:'2027-03-0'+day,checkout:'2027-03-0'+(day+1),rooms_count:1,
        room_ids:[1],category:'Heritage',meal_plan:'CP',nightly_rate:4500,amount_paid:0,
        request_id:randomUUID()}});
      const result=await response.json();
      assert.equal(response.status(),201,JSON.stringify(result));
      return result.id;
    };
    const old=await booking(1),current=await booking(4);
    createProforma(db,old,{bill_to:'Test Tours',bill_to_address:'12 Synthetic Street'});
    const page=await context.newPage();
    await page.goto(home+'#guests');
    await page.fill('#guest-search','Test Tours');
    const match=page.locator('#guest-list .guest-row').filter({hasText:'Zara Example'});
    await match.getByRole('button',{name:'New booking'}).click();
    const profile='#booking-guest-profile';
    assert.equal(await page.inputValue(profile),String(guestId));
    assert.equal(await page.inputValue('#booking-form [name=company_name]'),'Test Tours');
    await page.goto(home+'?edit#bookings');
    await page.locator('.booking-row button:enabled').filter({hasText:/^Edit$/}).first().click();
    assert.equal(await page.inputValue(profile),String(guestId));
    await page.evaluate(()=>document.querySelector('#refresh-workspace').click());
    await page.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
    assert.equal(await page.inputValue(profile),String(guestId));
    assert.equal(await page.isChecked('#room-assignment-list input[value="1"]'),true);
    await page.fill('#booking-form [name=nightly_rate]','4800');
    await page.click('#booking-submit');
    await page.locator('#booking-dialog').waitFor({state:'hidden'});
    assert.equal(db.prepare('SELECT guest_id FROM bookings WHERE id=?').get(current).guest_id,guestId);
    await page.goto(home+'#dashboard');
    await page.click('#home-primary');
    await page.fill('#booking-guest-search','Zara');
    await page.waitForFunction(()=>document.querySelector('#booking-guest-profile').options.length===2);
    await page.selectOption(profile,String(guestId));
    assert.equal(await page.inputValue('#booking-form [name=guest_name]'),'Zara Example');
    await page.goto(home+'?invoice#dashboard');
    await page.click('#desk-invoice');
    const input=name=>page.locator('#invoice-form [name='+name+']');
    await input('guest_name').fill('Zara');
    await page.click('#invoice-guest-options button');
    assert.equal(await input('bill_to').inputValue(),'Test Tours');
    assert.equal(await input('bill_to_address').inputValue(),'');
    await page.click('#invoice-address-options button');
    assert.equal(await input('bill_to_address').inputValue(),'12 Synthetic Street');
    await input('bill_to').fill('Private group');
    assert.equal(await input('bill_to_address').inputValue(),'');
    await input('bill_to_address').fill('Manual address');
    await input('guest_name').fill('Zara');
    await page.click('#invoice-guest-options button');
    assert.equal(await input('bill_to').inputValue(),'Private group');
    assert.equal(await input('bill_to_address').inputValue(),'Manual address');
    assert.equal(await page.locator('#room-descriptions option[value="Heritage - CP basis"]').count(),1);
    assert.equal(await input('rate').inputValue(),'');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,1);
    console.log('PASS: directory beyond 50, linked booking edit, explicit guest and billing reuse');
  }finally{await context.close();server.close();db.close();}
}
