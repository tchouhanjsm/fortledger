import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';

export async function runBookingEditConcurrency(browser){
  const db=openDatabase(':memory:');
  const password='synthetic-two-editors-password-123';
  for(const role of ['manager','frontdesk'])createStaff(db,{username:'qa-'+role,display_name:role,role,password});
  const server=createApp(db,{authRecord:createPasswordRecord(password),businessDate:()=> '2027-03-10'}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const contexts=[];
  try{
    const a=await browser.newContext({viewport:{width:1440,height:900}});contexts.push(a);
    const b=await browser.newContext({viewport:{width:390,height:844}});contexts.push(b);
    for(const [context,user] of [[a,'qa-manager'],[b,'qa-frontdesk']]){
      const response=await context.request.post(base+'/api/auth/login',{data:{username:user,password}});
      assert.equal(response.status(),200);
    }
    const created=await a.request.post(base+'/api/bookings',{data:{guest_name:'Synthetic two editor guest',checkin:'2027-03-10',
      checkout:'2027-03-11',rooms_count:1,room_ids:[3],category:'Unassigned',meal_plan:'CP',nightly_rate:4500,
      amount_paid:1500,advance_method:'upi',request_id:randomUUID()}});
    assert.equal(created.status(),201);const id=(await created.json()).id;
    const [manager,desk]=await Promise.all([a.newPage(),b.newPage()]);
    const open=async page=>{
      await page.locator('#booking-list .booking-row').filter({hasText:'Synthetic two editor guest'})
        .getByRole('button',{name:'Edit',exact:true}).click();
      await page.locator('#booking-dialog').waitFor();
    };
    for(const page of [manager,desk]){await page.goto(base+'/#bookings');await open(page);}
    await manager.fill('#booking-form [name=nightly_rate]','5500');
    await manager.locator('#room-assignment-list input[value="3"]').uncheck();
    await manager.locator('#room-assignment-list input[value="4"]').check();
    await desk.fill('#booking-form [name=company_name]','Desk update');
    await manager.click('#booking-submit');
    await manager.locator('#booking-dialog').waitFor({state:'hidden'});
    const auditCount=db.prepare('SELECT COUNT(*) n FROM operation_audit').get().n;
    await desk.click('#booking-submit');
    await desk.waitForFunction(()=>document.querySelector('#form-error').textContent.includes('No changes saved'));
    assert.equal(await desk.locator('#booking-dialog').isVisible(),true);
    assert.equal(await desk.locator('#booking-form [name=company_name]').inputValue(),'Desk update');
    assert.equal(await desk.locator('#room-assignment-list input[value="3"]').isChecked(),true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM operation_audit').get().n,auditCount);
    assert.deepEqual(db.prepare('SELECT nightly_rate_paise,company_name FROM bookings WHERE id=?').get(id),{nightly_rate_paise:550000,company_name:''});
    assert.deepEqual(db.prepare('SELECT room_id FROM booking_room_allocations WHERE booking_id=?').pluck().all(id),[4]);

    // The operator explicitly reopens current records, then reapplies only
    // the intended company edit. The original payment remains unduplicated.
    desk.once('dialog',dialog=>dialog.accept());
    await desk.click('#cancel-dialog');await desk.locator('#booking-dialog').waitFor({state:'hidden'});
    await desk.click('#refresh-workspace');
    await desk.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
    await open(desk);
    assert.equal(await desk.locator('#booking-form [name=nightly_rate]').inputValue(),'5500');
    assert.equal(await desk.locator('#room-assignment-list input[value="4"]').isChecked(),true);
    await desk.fill('#booking-form [name=company_name]','Reviewed desk update');
    await desk.click('#booking-submit');await desk.locator('#booking-dialog').waitFor({state:'hidden'});
    assert.deepEqual(db.prepare('SELECT nightly_rate_paise,company_name FROM bookings WHERE id=?').get(id),{nightly_rate_paise:550000,company_name:'Reviewed desk update'});
    assert.equal(db.prepare('SELECT SUM(amount_paise) n FROM payments WHERE booking_id=?').get(id).n,150000);

    // The existing room selector may move checked-in guests, but only after
    // the operator confirms the physical change. No confirmation, no write.
    assert.equal((await a.request.patch(base+'/api/bookings/'+id+'/status',{data:{status:'checked_in'}})).status(),200);
    await manager.click('#refresh-workspace');
    await manager.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
    await open(manager);
    await manager.locator('#room-assignment-list input[value="4"]').uncheck();
    await manager.click('#booking-submit');
    await manager.waitForFunction(()=>document.querySelector('#form-error').textContent.includes('physically assigned'));
    await manager.locator('#room-assignment-list input[value="5"]').check();
    const prompts=[];
    manager.once('dialog',async dialog=>{prompts.push(dialog.message());await dialog.dismiss();});
    await manager.click('#booking-submit');
    assert.equal(await manager.locator('#booking-dialog').isVisible(),true);
    assert.deepEqual(db.prepare('SELECT room_id FROM booking_room_allocations WHERE booking_id=?').pluck().all(id),[4]);
    manager.once('dialog',async dialog=>{prompts.push(dialog.message());await dialog.accept();});
    await manager.click('#booking-submit');await manager.locator('#booking-dialog').waitFor({state:'hidden'});
    assert.ok(prompts.every(message=>/physical room change.*marked dirty/.test(message)));
    assert.deepEqual(db.prepare('SELECT room_id FROM booking_room_allocations WHERE booking_id=?').pluck().all(id),[5]);
    assert.equal(db.prepare('SELECT status FROM room_housekeeping WHERE room_id=4').get().status,'dirty');
    assert.equal(db.prepare('SELECT status FROM room_housekeeping WHERE room_id=5').get().status,'ready');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM payments WHERE booking_id=?').get(id).n,1);
    // Real staff entry point: issued category proforma, later physical allocation.
    const groupResponse=await a.request.post(base+'/api/bookings',{data:{guest_name:'Synthetic issued category group',
      checkin:'2027-03-10',checkout:'2027-03-11',rooms_count:2,room_ids:[],category:'Unassigned',
      meal_plan:'CP',nightly_rate:4500,amount_paid:1000,advance_method:'upi',request_id:randomUUID()}});
    assert.equal(groupResponse.status(),201);const groupId=(await groupResponse.json()).id;
    const groupView=(await (await a.request.get(base+'/api/bookings')).json()).find(row=>row.id===groupId);
    const managerActor=(await (await a.request.get(base+'/api/me')).json()).id;
    assert.equal((await a.request.post(base+'/api/bookings/'+groupId+'/proforma',{data:{expected_edit_token:groupView.edit_review_token,expected_actor_id:managerActor}})).status(),201);
    const original=db.prepare('SELECT snapshot FROM invoices WHERE booking_id=?').get(groupId).snapshot;
    const refresh=async page=>{
      await page.click('#refresh-workspace');
      await page.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
    };
    const groupRow=page=>page.locator('#booking-list .booking-row').filter({hasText:'Synthetic issued category group'});
    const assign=async page=>{
      await groupRow(page).getByRole('button',{name:'Assign rooms',exact:true}).click();
      await page.locator('#booking-dialog').waitFor();
      assert.equal(await page.locator('#booking-form [name=nightly_rate]').isDisabled(),true);
      assert.equal(await page.locator('#booking-form [name=guest_name]').isDisabled(),true);
      assert.match(await page.locator('#form-total').textContent(),/Issued proforma.*remain unchanged/);
    };
    await refresh(manager);await refresh(desk);
    await assign(manager);await assign(desk);
    await manager.locator('#room-assignment-list input[value="1"]').check();
    await manager.click('#booking-submit');await manager.locator('#booking-dialog').waitFor({state:'hidden'});
    await desk.locator('#room-assignment-list input[value="2"]').check();
    await desk.click('#booking-submit');
    await desk.waitForFunction(()=>document.querySelector('#form-error').textContent.includes('No changes saved'));
    assert.equal(await desk.locator('#room-assignment-list input[value="2"]').isChecked(),true);
    desk.once('dialog',dialog=>dialog.accept());
    await desk.click('#cancel-dialog');await desk.locator('#booking-dialog').waitFor({state:'hidden'});
    await refresh(desk);await assign(desk);
    assert.equal(await desk.locator('#room-assignment-list input[value="1"]').isChecked(),true);
    assert.equal(await desk.locator('#room-assignment-list input[value="1"]').isDisabled(),true);
    await desk.locator('#room-assignment-list input[value="2"]').check();
    await desk.click('#booking-submit');await desk.locator('#booking-dialog').waitFor({state:'hidden'});
    await groupRow(desk).getByRole('button',{name:'Edit',exact:true}).waitFor();
    assert.equal(await groupRow(desk).getByRole('button',{name:'Edit',exact:true}).isDisabled(),true);
    assert.equal((await b.request.patch(base+'/api/bookings/'+groupId+'/status',{data:{status:'checked_in'}})).status(),200);
    assert.equal(db.prepare('SELECT snapshot FROM invoices WHERE booking_id=?').get(groupId).snapshot,original);
    assert.equal(db.prepare('SELECT SUM(amount_paise) n FROM payments WHERE booking_id=?').get(groupId).n,100000);
    assert.deepEqual(db.prepare('SELECT room_id FROM booking_room_allocations WHERE booking_id=? ORDER BY room_id').pluck().all(groupId),[1,2]);
    await refresh(desk);await open(desk);
    assert.equal(await desk.locator('#booking-form [name=nightly_rate]').isEnabled(),true,'Normal editor restores unlocked controls');
    await desk.click('#cancel-dialog');
    console.log('PASS: issued category proforma allows only physical allocation; two staff preserve original invoice and payment');
    console.log('PASS: manager/front-desk stale booking edit preserves draft, original advance and confirmed physical room move');
  }finally{
    await Promise.all(contexts.map(context=>context.close()));
    await new Promise(resolve=>server.close(resolve));db.close();
  }
}
if(process.argv[1]?.endsWith('booking-edit-concurrency.mjs')){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{await runBookingEditConcurrency(browser);}finally{await browser.close();}
}
