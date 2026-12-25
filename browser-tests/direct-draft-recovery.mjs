/* Synthetic interrupted direct draft saves; existing booking/proforma money is untouched. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';

export async function runDirectDraftRecovery(browser){
  const db=openDatabase(':memory:'),password='synthetic-direct-draft-browser-password';
  createStaff(db,{username:'draft-manager',display_name:'Synthetic manager',role:'manager',password});
  const server=createApp(db,{authRecord:createPasswordRecord(password)}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port,contexts=[];
  try{
    const context=await browser.newContext({viewport:{width:390,height:844}});contexts.push(context);
    const owner=await browser.newContext();contexts.push(owner);
    assert.equal((await owner.request.post(base+'/api/auth/login',{data:{username:'owner',password}})).status(),200);
    const booked=await owner.request.post(base+'/api/bookings',{data:{guest_name:'Synthetic existing linked stay',
      checkin:'2027-03-10',checkout:'2027-03-11',rooms_count:1,room_ids:[1],category:'Unassigned',
      meal_plan:'CP',nightly_rate:4500,amount_paid:1500,advance_method:'upi',request_id:randomUUID()}});
    assert.equal(booked.status(),201);const bookingId=(await booked.json()).id;
    const reviewed=(await (await owner.request.get(base+'/api/bookings')).json()).find(row=>row.id===bookingId);
    assert.equal((await owner.request.post(base+'/api/bookings/'+bookingId+'/proforma',{data:{
      expected_actor_id:0,expected_edit_token:reviewed.edit_review_token}})).status(),201);
    const ledger=()=>({bookings:db.prepare('SELECT * FROM bookings').all(),payments:db.prepare('SELECT * FROM payments').all(),
      invoices:db.prepare('SELECT * FROM invoices').all(),sequence:db.prepare('SELECT * FROM invoice_sequence').all()});
    const before=ledger(),page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    async function login(username){
      await page.goto(base+'/login.html');
      await page.fill('input[name=username]',username);await page.fill('input[name=password]',password);
      await page.getByRole('button',{name:'Sign in'}).click();await page.waitForURL(base+'/');await page.goto(base+'/#invoices');
      await page.locator('#invoices').waitFor();
    }
    const open=async()=>{await page.click('#direct-proforma');await page.locator('#invoice-dialog').waitFor();};
    const field=name=>page.locator('#invoice-form [name="'+name+'"]');
    const save=page.locator('#draft-save'),recovery=page.locator('#draft-recovery-message');
    const fill=async(name,advance)=>{
      await field('guest_name').fill(name);await field('bill_to').fill('Synthetic draft company');
      await field('checkin').fill('2027-03-01');await field('checkout').fill('2027-03-03');
      await field('description').fill('Heritage CP basis');await field('rate').fill('4500.25');await field('advance').fill(advance);
    };
    const count=()=>db.prepare('SELECT COUNT(*) n FROM direct_proforma_drafts').get().n;
    const pending=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('fortledger.direct-draft.pending.')));
    const close=async(discard=false)=>{
      await page.click('#cancel-invoice');
      if(discard)await page.getByRole('dialog',{name:'Discard unsaved changes?'}).getByRole('button',{name:'Discard changes'}).click();
      await page.locator('#invoice-dialog').waitFor({state:'hidden'});
    };
    await login('draft-manager');await open();await fill('Synthetic first draft','4500.00');
    const route='**/api/invoices/drafts',lookup='**/api/invoices/drafts/request/*';let firstReference;
    await page.route(route,async request=>{
      if(request.request().method()!=='POST')return request.continue();
      firstReference=request.request().postDataJSON().request_id;
      const response=await request.fetch();assert.equal(response.status(),201);await request.abort('failed');
    });
    await page.route(lookup,request=>request.abort('failed'));
    await save.click();await recovery.getByText(/lookup unavailable/).waitFor();
    assert.equal(count(),1);
    const original=db.prepare('SELECT * FROM direct_proforma_drafts').get(),storage=await pending();
    assert.equal(storage.length,1);assert.equal(storage[0][1],firstReference);
    assert.match(storage[0][1],/^[a-f0-9-]{36}$/);assert.doesNotMatch(JSON.stringify(storage),/Synthetic first|draft company/);
    assert.equal(await save.isDisabled(),true);
    await page.unrouteAll();await page.reload();
    // Same browser, different staff session cannot consume the old marker.
    await page.click('#logout');await page.waitForURL(base+'/login.html');await login('owner');await open();
    assert.equal(await page.locator('#draft-recovery').isVisible(),false);
    assert.equal((await pending())[0][1],firstReference);
    await close();await page.click('#logout');await page.waitForURL(base+'/login.html');
    await login('draft-manager');await open();await recovery.getByText(/Earlier draft #1 recovered/).waitFor();
    assert.equal(count(),1);assert.equal(await save.isDisabled(),true);
    // Changed inputs remain separate pending an explicit decision.
    await fill('Synthetic separate draft','2500.50');
    await page.click('#draft-use-recovered');
    const discard=page.getByRole('dialog',{name:'Open recovered saved draft?'});
    await discard.getByRole('button',{name:'Keep unchanged'}).click();
    assert.equal(await field('guest_name').inputValue(),'Synthetic separate draft');
    assert.equal(await field('advance').inputValue(),'2500.50');
    assert.equal((await pending())[0][1],firstReference);
    await page.click('#draft-keep-separate');
    await page.locator('#draft-status').getByText(/acknowledged/).waitFor();
    assert.equal((await pending()).length,0);assert.equal(count(),1);
    await save.click();await page.locator('#draft-status').getByText(/Draft #2 saved/).waitFor();
    assert.equal(count(),2);assert.deepEqual(db.prepare('SELECT * FROM direct_proforma_drafts WHERE id=1').get(),original);
    await close();
    // A lost response with a successful lookup still requires explicit
    // original acknowledgement, and opening it does not create another row.
    await open();await fill('Synthetic recovered inline','1200');
    await page.route(route,async request=>{
      if(request.request().method()!=='POST')return request.continue();
      const response=await request.fetch();assert.equal(response.status(),201);await request.abort('failed');
    });
    await save.click();await recovery.getByText(/Earlier draft #3 recovered/).waitFor();
    assert.equal(count(),3);await page.unrouteAll();
    await page.click('#draft-use-recovered');
    await page.locator('#draft-status').getByText(/Recovered draft #3 opened/).waitFor();
    assert.equal((await pending()).length,0);assert.equal(await field('guest_name').inputValue(),'Synthetic recovered inline');
    // Normal existing version conflict still offers an unsaved copy; never
    // silently overwrites the other operator's edit.
    const current=await (await owner.request.get(base+'/api/invoices/drafts/3')).json();
    const updated=await owner.request.post(base+'/api/invoices/drafts',{data:{id:3,version:current.version,
      body:{...current.body,guest_name:'Synthetic other staff edit'}}});
    assert.equal(updated.status(),200);
    await field('guest_name').fill('Synthetic stale editor');await save.click();
    await page.locator('#invoice-dialog-title').getByText('Unsaved copy').waitFor();
    assert.equal(await field('guest_name').inputValue(),'Synthetic stale editor');
    assert.equal(JSON.parse(db.prepare('SELECT body FROM direct_proforma_drafts WHERE id=3').get().body).guest_name,'Synthetic other staff edit');
    assert.equal(count(),3);await close(true);
    // An unrecorded interrupted POST retains its exact reference through
    // close/reopen. Only an explicit re-review can retry it.
    await open();await fill('Synthetic unrecorded draft','333.33');let missingReference;
    await page.route(route,request=>{
      if(request.request().method()!=='POST')return request.continue();
      missingReference=request.request().postDataJSON().request_id;return request.abort('failed');
    });
    await save.click();await recovery.getByText(/No saved draft was found/).waitFor();
    assert.equal(count(),3);assert.equal((await pending())[0][1],missingReference);
    await page.unrouteAll();await close(true);await open();
    await recovery.getByText(/No saved draft was found/).waitFor();await fill('Synthetic unrecorded draft','333.33');
    await page.route(route,request=>{
      if(request.request().method()!=='POST')return request.continue();
      assert.equal(request.request().postDataJSON().request_id,missingReference);return request.continue();
    });
    const dismissed=new Promise(resolve=>page.once('dialog',async dialog=>{await dialog.dismiss();resolve();}));
    await save.click();await dismissed;
    await page.waitForFunction(()=>!document.querySelector('#draft-save').disabled);
    assert.equal(count(),3);assert.equal((await pending())[0][1],missingReference);
    const accepted=new Promise(resolve=>page.once('dialog',async dialog=>{await dialog.accept();resolve();}));
    await save.click();await accepted;
    await page.locator('#draft-status').getByText(/Draft #4 saved/).waitFor();await page.unrouteAll();await close();
    assert.equal(count(),4);assert.equal((await pending()).length,0);
    // Existing saved-draft duplication remains explicit and clears advance.
    await page.locator('#draft-picker').selectOption('1');await page.click('#draft-copy');
    await page.locator('#invoice-dialog').waitFor();
    assert.equal(await field('guest_name').inputValue(),'Synthetic first draft');
    assert.equal(await field('advance').inputValue(),'');
    await close();
    assert.equal(count(),4);assert.deepEqual(ledger(),before);
    assert.deepEqual(errors,[]);
    console.log('PASS: new draft lost response+lookup/reload and actor handoff, explicit recovery/separate draft, unrecorded same-ID retry, stale edit/duplicate and unchanged linked invoice/ledger.');
  }finally{await Promise.all(contexts.map(context=>context.close()));await new Promise(resolve=>server.close(resolve));db.close();}
}
if(process.argv[1]?.endsWith('direct-draft-recovery.mjs')){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{await runDirectDraftRecovery(browser);}finally{await browser.close();}
}
