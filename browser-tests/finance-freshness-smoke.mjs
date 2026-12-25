import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';

export async function runFinanceFreshnessSmoke(browser){
  const db=openDatabase(':memory:');
  let hostBusinessDate='2026-12-23';
  const server=createApp(db,{businessDate:()=>hostBusinessDate}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/#dashboard';
  const contexts=await Promise.all([browser.newContext(),browser.newContext()]);
  try{
    const [a,b]=await Promise.all(contexts.map(c=>c.newPage()));
    const old=new Date('2026-12-23T18:29:00Z');
    for(const p of [a,b]){
      await p.clock.install({time:p===a?old:new Date('2026-12-25T18:29:00Z')});
      await p.goto(url);
      await p.waitForFunction(()=>document.querySelector('#desk-out').textContent==='₹0.00');
      assert.equal(await p.locator('#expense-form [name=business_date]').inputValue(),'2026-12-23');
      await p.click('#home-cashbook summary');
      await p.waitForFunction(()=>document.querySelector('#cashbook-status').textContent.includes('No entries'));
    }
    assert.match(await b.locator('#desk-finance-date').innerText(),/device date differs.*Hotel host date used/);
    // A separate staff browser posts an expense; B sees summary and register from one
    // refresh, without reloading the workspace or overwriting an unsaved expense.
    await a.click('#desk-pay');
    await a.fill('#expense-amount','850');
    await a.fill('#expense-form [name=note]','Synthetic groceries');
    await a.click('#expense-form button[type=submit]');
    await a.waitForFunction(()=>document.querySelector('#desk-out').textContent==='₹850.00');
    await b.click('#desk-pay');
    await b.fill('#expense-amount','123');
    await b.fill('#expense-form [name=note]','Unsubmitted draft');
    await b.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await b.waitForFunction(()=>document.querySelector('#desk-out').textContent==='₹850.00'&&
      document.querySelector('#cashbook-status').textContent.includes('Out ₹850.00'));
    assert.equal(await b.locator('#expense-amount').inputValue(),'123');
    assert.equal(await b.locator('#expense-form [name=note]').inputValue(),'Unsubmitted draft');
    // Move across real India business midnight on both devices. A's unedited
    // defaults roll; B's unsaved amount and selected historical register stay.
    await b.fill('#cashbook-date','2026-12-22');
    await b.waitForFunction(()=>document.querySelector('#cashbook-status').textContent.startsWith('2026-12-22'));
    // Only the host crosses midnight. A remains on its old device day and B is skewed.
    hostBusinessDate='2026-12-24';
    for(const p of [a,b]){
      await p.clock.setSystemTime(p===a?old:new Date('2026-12-25T18:31:00Z'));
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await p.waitForFunction(()=>document.querySelector('#desk-finance-date').textContent.includes('2026-12-24')&&
        document.querySelector('#desk-out').textContent==='₹0.00');
    }
    assert.match(await a.locator('#desk-finance-date').innerText(),/device date differs.*Hotel host date used/);
    assert.equal(await a.locator('#expense-form [name=business_date]').inputValue(),'2026-12-24');
    assert.equal(await a.locator('#cashbook-date').inputValue(),'2026-12-24');
    assert.equal(await b.locator('#expense-form [name=business_date]').inputValue(),'2026-12-23');
    assert.equal(await b.locator('#cashbook-date').inputValue(),'2026-12-22');
    assert.match(await b.locator('#expense-date-awareness').innerText(),/differs from today.*retained/);
    assert.equal(await b.locator('#expense-amount').inputValue(),'123');
    assert.equal(db.prepare('SELECT count(*) n FROM expenses').get().n,1);
    // An old cashbook response must not repaint a newly chosen date.
    let heldResolve,startedResolve;
    const held=new Promise(r=>heldResolve=r),started=new Promise(r=>startedResolve=r);
    await b.route('**/api/finance/desk?*',async route=>{
      const request=new URL(route.request().url());
      if(request.searchParams.get('date')==='2026-12-23'){
        const response=await route.fetch();startedResolve();await held;
        await route.fulfill({response});
      }else await route.continue();
    });
    await b.fill('#cashbook-date','2026-12-23');
    await started;
    await b.fill('#cashbook-date','2026-12-24');
    await b.waitForFunction(()=>document.querySelector('#cashbook-status').textContent.startsWith('2026-12-24'));
    heldResolve();
    await b.waitForTimeout(150);
    assert.match(await b.locator('#cashbook-status').innerText(),/^2026-12-24/);
    await b.unroute('**/api/finance/desk?*');
    // Manual historical dates must remain pinned after fresh server reads.
    await a.fill('#expense-form [name=business_date]','2026-12-22');
    await a.click('#refresh-workspace');
    await a.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
    assert.equal(await a.locator('#expense-form [name=business_date]').inputValue(),'2026-12-22');
    assert.match(await a.locator('#expense-date-awareness').innerText(),/Review the date/);
    // Count cash manually. Only the selected day's cash movements affect the preview.
    await a.click('#home-closing summary');
    const form=a.locator('#daily-close-form');
    const comparison=a.locator('#daily-close-difference');
    await form.locator('[name=business_date]').fill('2026-12-23');
    await form.locator('[name=opening_cash]').fill('1000');
    assert.equal(await comparison.isVisible(),false);
    await form.locator('[name=counted_cash]').fill('149.25');
    await comparison.waitFor();
    assert.match(await comparison.innerText(),/Expected ₹150.00 · Counted ₹149.25 · Short ₹0.75/);
    await form.locator('[name=acknowledge_discrepancy]').check();
    await form.locator('[name=counted_cash]').fill('150.10');
    assert.equal(await form.locator('[name=acknowledge_discrepancy]').isChecked(),false);
    assert.match(await comparison.innerText(),/Over ₹0.10/);
    await form.locator('[name=counted_cash]').fill('150');
    assert.match(await comparison.innerText(),/Cash matches/);
    await form.locator('[name=business_date]').fill('');
    assert.equal(await comparison.isVisible(),false);
    await form.locator('[name=business_date]').fill('2026-12-24');
    await comparison.waitFor();
    assert.match(await comparison.innerText(),/Expected ₹1,000.00.*Short ₹850.00/);
    assert.equal(await form.locator('[name=counted_cash]').inputValue(),'150');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM daily_closes').get().n,0);
    const confirmations=[];
    a.on('dialog',async dialog=>{confirmations.push(dialog.message());await dialog.accept();});
    await form.locator('[name=acknowledge_discrepancy]').check();
    await a.route('**/api/finance/closing',async route=>{
      // A second desk deliberately confirms the retained historical date after midnight.
      b.once('dialog',async dialog=>{assert.match(dialog.message(),/2026-12-23 differs from hotel today 2026-12-24/);await dialog.accept();});
      await b.click('#expense-form button[type=submit]');
      await b.waitForFunction(()=>document.querySelector('#expense-message').textContent.includes('Expense saved.'));
      // A normal workspace refresh while the first close is in flight
      // must keep that submission locked, even if the status read finishes.
      await a.evaluate(()=>document.querySelector('#refresh-workspace').click());
      await a.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
      assert.equal(await form.locator('button[type=submit]').isDisabled(),true);
      assert.equal(await form.locator('[name=counted_cash]').isDisabled(),true);
      assert.equal(await comparison.isVisible(),false);
      await route.continue();
    },{times:1});
    await form.locator('[name=business_date]').fill('2026-12-23');
    await comparison.waitFor();
    await form.locator('button[type=submit]').click();
    await a.waitForFunction(()=>document.querySelector('#daily-close-message').textContent.includes('Closing totals changed'));
    await comparison.waitFor();
    assert.match(confirmations[0],/2026-12-23.*\n.*Cash matches/);
    assert.match(await comparison.innerText(),/Expected ₹27.00.*Over ₹123.00/);
    assert.equal(await form.locator('[name=counted_cash]').inputValue(),'150');
    assert.equal(await form.locator('button[type=submit]').isEnabled(),true);
    assert.equal(await form.locator('[name=acknowledge_discrepancy]').isChecked(),false);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM daily_closes').get().n,0);
    await form.locator('[name=counted_cash]').fill('27');
    await form.locator('button[type=submit]').click();
    await a.waitForFunction(()=>document.querySelector('#daily-close-summary').textContent.includes('Closing recorded'));
    assert.equal(await comparison.isVisible(),false);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM daily_closes').get().n,1);
    const close=db.prepare('SELECT business_date,opening_cash_paise,counted_cash_paise,expected_cash_paise,discrepancy_paise FROM daily_closes').get();
    assert.deepEqual(close,{business_date:'2026-12-23',opening_cash_paise:100000,counted_cash_paise:2700,expected_cash_paise:2700,discrepancy_paise:0});
    console.log('PASS: coherent two-browser finance refresh and India midnight draft/date retention');
  }finally{
    await Promise.all(contexts.map(c=>c.close()));
    await new Promise(resolve=>server.close(resolve));db.close();
  }
}
if(process.argv[1]&&process.argv[1].endsWith('finance-freshness-smoke.mjs')){
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{await runFinanceFreshnessSmoke(browser);}finally{await browser.close();}
}
