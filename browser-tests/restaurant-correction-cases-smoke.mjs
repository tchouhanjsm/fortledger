/* Synthetic manager/owner workflow for immutable restaurant correction cases.
 * This test never prints, refunds, issues tax documents or changes guest money. */
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {importMenuCsv,createRestaurantBill} from '../src/restaurant.js';
import {dailyCollections,dailyCashbook} from '../src/daily-collections.js';
import {createDailyClose,getDailyClose} from '../src/daily-close.js';
import {hotelBusinessDate} from '../src/hotel-clock.js';
import {randomUUID} from 'node:crypto';

export async function runRestaurantCorrectionCasesSmoke(browser){
  for(const width of [390,1440]){
    const db=openDatabase(':memory:');
    importMenuCsv(db,'name,category,price,tax_rate\nSynthetic Tea,Drinks,80,5');
    const bill=createRestaurantBill(db,{payment_method:'cash',
      items:[{menu_item_id:1,quantity:2}]});
    const saved=db.prepare('SELECT * FROM restaurant_bills WHERE id=?').get(bill.id);
    const day=hotelBusinessDate(),collections=dailyCollections(db,day),cashbook=dailyCashbook(db,day);
    createDailyClose(db,{business_date:day,request_id:randomUUID(),opening_cash:0,counted_cash:160,
      reviewed_methods:collections.by_method},{id:0,username:'owner',role:'owner'});
    const close=getDailyClose(db,day);
    const managerPass='synthetic-manager-correction-password';
    const ownerPass='synthetic-owner-correction-password';
    createStaff(db,{username:'case-manager',display_name:'Correction Manager',role:'manager',
      password:managerPass});
    const server=createApp(db,{authRecord:createPasswordRecord(ownerPass)}).listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    const base='http://127.0.0.1:'+server.address().port;
    const context=await browser.newContext({viewport:{width,height:900}});
    let ownerContext=null;
    try{
      async function signIn(page,username,password){
        await page.goto(base+'/login.html');
        await page.locator('input[name=username]').fill(username);
        await page.locator('input[name=password]').fill(password);
        await page.getByRole('button',{name:'Sign in'}).click();
        await page.waitForURL(base+'/');
        await page.goto(base+'/#restaurant-admin');
        await page.locator('#restaurant-admin').waitFor({state:'visible'});
      }
      const page=await context.newPage();
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await signIn(page,'case-manager',managerPass);
      const card=page.locator('#restaurant-bill-'+bill.id);
      await card.waitFor({state:'visible'});
      const panel=card.locator('.restaurant-correction-review');
      await panel.locator('summary').click();
      await panel.locator('input[type=checkbox]').check();
      await panel.locator('input[type=number]').fill('1');
      await panel.locator('textarea').first().fill('Guest received only one tea');
      await panel.getByRole('button',{name:'Calculate impact'}).click();
      await panel.getByText('Estimated correction:').waitFor({state:'visible'});
      assert.match(await panel.locator('.restaurant-correction-result').textContent(),/80\.00/);
      let expectedCases=1;
      if(width===390){
        const caseRoute='**/api/restaurant/bills/'+bill.id+'/correction-cases';
        const lookupRoute='**/api/restaurant/correction-cases/request/*';
        let originalId;
        await page.route(caseRoute,async route=>{
          if(route.request().method()!=='POST')return route.continue();
          originalId=route.request().postDataJSON().request_id;
          const recorded=await route.fetch();assert.equal(recorded.status(),201);
          await route.abort('failed');
        });
        await page.route(lookupRoute,route=>route.abort('failed'));
        await panel.getByRole('button',{name:'Record case for owner review'}).click();
        await panel.getByText(/Case save not confirmed/).waitFor();
        assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_correction_cases').get().n,1);
        const pending=await page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('fortledger.restaurant-correction.pending.')));
        assert.equal(pending.length,1);assert.equal(pending[0][1],originalId);
        assert.ok(pending[0][0].endsWith('.'+bill.id));
        assert.doesNotMatch(JSON.stringify(pending),/Guest received|80\.00|Tea/);
        await page.unrouteAll();
        // A genuine staff handoff on the same browser cannot consume another
        // operator's opaque pending reference. Ordinary owner history remains available.
        await page.click('#logout');await page.waitForURL(base+'/login.html');
        await signIn(page,'owner',ownerPass);await panel.locator('summary').click();
        assert.equal(await panel.getByRole('button',{name:'Acknowledge recovered case'}).isVisible(),false);
        assert.equal(await panel.getByRole('button',{name:'Check earlier case'}).isVisible(),false);
        assert.equal(await page.evaluate(key=>localStorage.getItem(key),pending[0][0]),originalId);
        await page.click('#logout');await page.waitForURL(base+'/login.html');
        await signIn(page,'case-manager',managerPass);await panel.locator('summary').click();
        await panel.getByText(/Previous case #.*recovered/).waitFor();
        assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_correction_cases').get().n,1);
        assert.equal(await panel.getByRole('button',{name:'Calculate impact'}).isDisabled(),true);
        assert.equal(await page.evaluate(key=>localStorage.getItem(key),pending[0][0]),originalId);
        // Reload once more before acknowledgement. The original remains
        // recoverable and no POST is sent during recovery.
        await page.reload();await panel.locator('summary').click();
        await panel.getByText(/Previous case #.*recovered/).waitFor();
        await panel.getByRole('button',{name:'Acknowledge recovered case'}).click();
        await panel.getByText(/acknowledged/).waitFor();
        assert.equal(await page.evaluate(key=>localStorage.getItem(key),pending[0][0]),null);
        // Legitimate separate review of the same source line is still allowed.
        await panel.locator('input[type=checkbox]').check();await panel.locator('input[type=number]').fill('1');
        await panel.locator('textarea').first().fill('Separate later service concern for same tea');
        await panel.getByRole('button',{name:'Calculate impact'}).click();
        await panel.getByRole('button',{name:'Record case for owner review'}).click();
        await panel.getByText(/recorded for owner review/).waitFor();expectedCases++;
        // If no write occurred, no fresh reference may be substituted. Close
        // and reopen, rereview and explicitly retry with the original UUID.
        await panel.locator('textarea').first().fill('Synthetic unrecorded request after interruption');
        await panel.getByRole('button',{name:'Calculate impact'}).click();
        let missingId;
        await page.route(caseRoute,route=>{
          if(route.request().method()!=='POST')return route.continue();
          missingId=route.request().postDataJSON().request_id;return route.abort('failed');
        });
        await panel.getByRole('button',{name:'Record case for owner review'}).click();
        await panel.getByText(/Case save not confirmed/).waitFor();
        assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_correction_cases').get().n,expectedCases);
        assert.equal(await page.evaluate(key=>localStorage.getItem(key),pending[0][0]),missingId);
        await page.unrouteAll();await panel.locator('summary').click();await panel.locator('summary').click();
        await panel.getByText(/No saved case was found/).waitFor();
        await panel.getByRole('button',{name:'Calculate impact'}).click();
        await page.route(caseRoute,route=>{
          if(route.request().method()!=='POST')return route.continue();
          assert.equal(route.request().postDataJSON().request_id,missingId);
          return route.continue();
        });
        page.once('dialog',dialog=>dialog.accept());
        await panel.getByRole('button',{name:'Record case for owner review'}).click();
        await panel.getByText(/recorded for owner review/).waitFor();expectedCases++;
        assert.equal(await page.evaluate(key=>localStorage.getItem(key),pending[0][0]),null);
        await page.unrouteAll();
        console.log('PASS: correction case survives lost committed response and lookup, actor handoff, reload and acknowledgement; unrecorded retry retains original opaque ID');
      }else{
        await panel.getByRole('button',{name:'Record case for owner review'}).click();
      }
      await page.waitForFunction(()=>document.querySelector('.restaurant-correction-case-card')?.textContent?.includes('awaiting owner'));
      assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_correction_cases').get().n,expectedCases);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_correction_case_reviews').get().n,0);
      assert.deepEqual(db.prepare('SELECT * FROM restaurant_bills WHERE id=?').get(bill.id),saved);
      assert.equal(await panel.getByRole('button',{name:'Record owner decision'}).count(),0);
      // Separate browser cookies: an already logged-in manager visiting /login.html
      // is redirected to the workspace instead of seeing a second login form.
      ownerContext=await browser.newContext({viewport:{width,height:900}});
      const ownerPage=await ownerContext.newPage();
      ownerPage.on('pageerror',e=>errors.push(e.message));
      await signIn(ownerPage,'owner',ownerPass);
      const ownerCard=ownerPage.locator('#restaurant-bill-'+bill.id);
      await ownerCard.waitFor({state:'visible'});
      const ownerPanel=ownerCard.locator('.restaurant-correction-review');
      await ownerPanel.locator('summary').click();
      await ownerPanel.getByRole('button',{name:'View correction case history'}).click();
      const originalCard=ownerPanel.locator('.restaurant-correction-case-card').filter({hasText:'Guest received only one tea'});
      await originalCard.waitFor({state:'visible'});
      await originalCard.locator('select').selectOption('needs_accountant');
      await originalCard.locator('textarea').fill(
        'Accountant must review tax and payment treatment');
      await originalCard.getByRole('button',{name:'Record owner decision'}).click();
      await originalCard.getByText(/Owner decision: needs accountant/).waitFor();
      assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_correction_case_reviews').get().n,1);
      assert.deepEqual(db.prepare('SELECT * FROM restaurant_bills WHERE id=?').get(bill.id),saved);
      assert.deepEqual(dailyCollections(db,day),collections);
      assert.deepEqual(dailyCashbook(db,day),cashbook);
      assert.deepEqual(getDailyClose(db,day),close);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM payments').get().n,0);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM restaurant_settlements').get().n,0);
      assert.deepEqual(errors,[],'No UI runtime failures at '+width+'px');
      console.log('PASS: manager saves nonfinancial correction case, owner records immutable disposition at '+width+'px');
    }finally{
      await ownerContext?.close();
      await context.close();
      await new Promise(resolve=>server.close(resolve));
      db.close();
    }
  }
}
