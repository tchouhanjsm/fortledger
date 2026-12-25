/* Synthetic linked proforma issue/recovery; no statutory document or real money. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {FIXED_TERMS} from '../src/terms.js';

export async function runReviewedProforma(browser){
  const db=openDatabase(':memory:'),password='synthetic-proforma-review-password-123';
  for(const role of ['manager','frontdesk'])createStaff(db,{username:'review-'+role,display_name:role,role,password});
  const server=createApp(db,{authRecord:createPasswordRecord(password),businessDate:()=> '2027-03-10'}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const contexts=[];
  try{
    const managerContext=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});contexts.push(managerContext);
    const deskContext=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true});contexts.push(deskContext);
    for(const [context,role] of [[managerContext,'manager'],[deskContext,'frontdesk']])
      assert.equal((await context.request.post(base+'/api/auth/login',{data:{username:'review-'+role,password}})).status(),200);
    const booking=await deskContext.request.post(base+'/api/bookings',{data:{guest_name:'Synthetic reviewed invoice guest',
      company_name:'Original company',checkin:'2027-03-10',checkout:'2027-03-11',rooms_count:1,
      room_ids:[1],category:'Unassigned',meal_plan:'CP',nightly_rate:4500,amount_paid:1500,advance_method:'upi',request_id:randomUUID()}});
    assert.equal(booking.status(),201);const id=(await booking.json()).id;
    const manager=await managerContext.newPage(),desk=await deskContext.newPage(),errors=[];
    manager.on('pageerror',error=>errors.push(error.message));desk.on('pageerror',error=>errors.push(error.message));
    const modal=page=>page.locator('#invoice-dialog'),field=(page,name)=>page.locator('#invoice-form [name="'+name+'"]');
    const submit=page=>modal(page).getByRole('button',{name:'Issue proforma PDF'});
    const original=page=>page.locator('#linked-proforma-original');
    const open=async page=>{
      await page.goto(base+'/#invoices');
      await page.locator('#invoice-booking-select').selectOption(String(id));
      await page.click('#invoice-create-proforma');await modal(page).waitFor();
    };
    await open(manager);await open(desk);
    await field(manager,'bill_to').fill('Synthetic actually issued recipient');
    await field(manager,'description').fill('Original reviewed room line');
    await field(desk,'bill_to').fill('Desk competing recipient');
    assert.match(await manager.locator('#invoice-totals').textContent(),/1,500\.00.*3,000\.00/);
    // Real another-shift advance changes the source after the preview opens.
    const row=(await (await deskContext.request.get(base+'/api/bookings')).json()).find(r=>r.id===id);
    const payment=await deskContext.request.post(base+'/api/bookings/'+id+'/payments',{data:{
      amount:500,method:'cash',request_id:randomUUID(),expected_due_paise:row.due_paise,
      expected_paid_paise:row.paid_paise,expected_total_paise:row.total_paise}});
    assert.equal(payment.status(),201);
    await submit(manager).click();
    await manager.locator('#linked-proforma-message').getByText(/No issued original was found/).waitFor();
    assert.equal(db.prepare('SELECT COUNT(*) n FROM invoices').get().n,0);
    assert.equal(await submit(manager).isDisabled(),true);
    assert.equal(await field(manager,'bill_to').inputValue(),'Synthetic actually issued recipient');
    await manager.click('#linked-proforma-check');
    await manager.locator('#linked-proforma-message').getByText(/Review the current booking/).waitFor();
    assert.match(await manager.locator('#invoice-totals').textContent(),/2,000\.00.*2,500\.00/);
    assert.equal(await submit(manager).isEnabled(),true);
    // Lose the committed response and the immediate authoritative lookup.
    const route='**/api/bookings/'+id+'/proforma';let writes=0;
    await manager.route(route,async request=>{
      if(request.request().method()!=='POST')return request.abort('failed');
      writes++;const issued=await request.fetch();assert.equal(issued.status(),201);
      await request.abort('failed');
    });
    await submit(manager).click();
    await manager.locator('#linked-proforma-message').getByText(/original lookup unavailable/).waitFor();
    assert.equal(writes,1);assert.equal(await submit(manager).isDisabled(),true);
    const saved=db.prepare('SELECT * FROM invoices').get(),snapshot=JSON.parse(saved.snapshot);
    assert.equal(snapshot.bill_to,'Synthetic actually issued recipient');assert.equal(snapshot.terms,FIXED_TERMS);
    assert.deepEqual([snapshot.total_paise,snapshot.paid_paise,snapshot.due_paise],[450000,200000,250000]);
    const payments=db.prepare('SELECT * FROM payments ORDER BY id').all();
    assert.equal(payments.length,2);
    await manager.unrouteAll();
    await field(manager,'bill_to').fill('Unsaved revised recipient');
    await field(manager,'description').fill('Unsaved revised room line');
    assert.match(await manager.locator('#proforma-paper').textContent(),/Unsaved revised recipient/);
    assert.equal(await submit(manager).isDisabled(),true);
    // A competing issue from another staff session returns the same saved
    // document, not the competing draft and not another sequence number.
    const deskDownloads=[];desk.on('download',download=>deskDownloads.push(download));
    await submit(desk).click();
    await original(desk).getByText(/Saved original/).waitFor();
    assert.equal(await field(desk,'bill_to').inputValue(),'Desk competing recipient');
    assert.match(await original(desk).textContent(),/Synthetic actually issued recipient/);
    assert.doesNotMatch(await original(desk).textContent(),/Desk competing recipient/);
    assert.equal(await submit(desk).isDisabled(),true);assert.equal(deskDownloads.length,0);
    // Explicit read-only recovery shows original next to retained edits.
    const managerDownloads=[];manager.on('download',download=>managerDownloads.push(download));
    await manager.click('#linked-proforma-check');
    await original(manager).getByText(/Saved original/).waitFor();
    assert.equal(await field(manager,'bill_to').inputValue(),'Unsaved revised recipient');
    assert.equal(await field(manager,'description').inputValue(),'Unsaved revised room line');
    assert.match(await original(manager).textContent(),/Synthetic actually issued recipient.*Original reviewed room line/s);
    assert.match(await original(manager).textContent(),/Cancellation:/);
    assert.doesNotMatch(await original(manager).textContent(),/Unsaved revised recipient|Unsaved revised room line/);
    assert.equal(await submit(manager).isDisabled(),true);assert.equal(managerDownloads.length,0);
    const [file]=await Promise.all([manager.waitForEvent('download'),original(manager).getByRole('link',{name:'View original PDF'}).click()]);
    assert.match(file.suggestedFilename(),/-proforma\.pdf$/);
    const stream=await file.createReadStream(),chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).subarray(0,5).toString(),'%PDF-');
    assert.equal(await modal(manager).isVisible(),true,'Viewing original preserves unsaved editor');
    await manager.click('#cancel-invoice');
    await manager.getByRole('dialog',{name:'Discard unsaved changes?'}).waitFor();
    await manager.getByRole('dialog',{name:'Discard unsaved changes?'}).getByRole('button',{name:'Keep unchanged'}).click();
    assert.equal(await field(manager,'bill_to').inputValue(),'Unsaved revised recipient');
    await manager.click('#cancel-invoice');
    await manager.getByRole('dialog',{name:'Discard unsaved changes?'}).getByRole('button',{name:'Discard changes'}).click();
    await modal(manager).waitFor({state:'hidden'});
    // Reopen from the normal booking row after full reload: original only,
    // no automatic download, no new financial request.
    await manager.goto(base+'/#bookings');await manager.reload();
    const card=manager.locator('.booking-row').filter({hasText:'Synthetic reviewed invoice guest'});
    await card.getByText('More actions',{exact:true}).click();
    await card.getByRole('button',{name:'Proforma PDF'}).click();
    await original(manager).getByText(/Saved original/).waitFor();
    assert.equal(await manager.locator('#invoice-edit-workspace').isVisible(),false);
    assert.match(await original(manager).textContent(),/Synthetic actually issued recipient/);
    assert.equal(managerDownloads.length,1);
    assert.deepEqual(db.prepare('SELECT * FROM invoices').all(),[saved]);
    assert.equal(db.prepare('SELECT last_number FROM invoice_sequence').get().last_number,1);
    assert.deepEqual(db.prepare('SELECT * FROM payments ORDER BY id').all(),payments);
    assert.deepEqual(errors,[]);
    console.log('PASS: reviewed linked proforma blocks stale paid state, recovers one original after lost response/lookup and competing staff, retains edits separately, explicit original PDF and reload/reopen');
  }finally{await Promise.all(contexts.map(context=>context.close()));await new Promise(resolve=>server.close(resolve));db.close();}
}
if(process.argv[1]?.endsWith('reviewed-proforma.mjs')){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{await runReviewedProforma(browser);}finally{await browser.close();}
}
