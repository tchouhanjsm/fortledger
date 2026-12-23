import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';

const db=openDatabase(':memory:'),password='synthetic-test-owner-pass-123';
const server=createApp(db,{authRecord:createPasswordRecord(password)}).listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch();
try{
  const ctx=await browser.newContext({viewport:{width:390,height:844}});
  ctx.setDefaultTimeout(10000);
  const login=await ctx.request.post(base+'/api/auth/login',{data:{username:'owner',password}});
  assert.equal(login.status(),200);
  async function dashboard(page){
    await page.goto(base+'/#dashboard');
    await page.waitForSelector('#desk-pay');
    await page.waitForFunction(()=>document.querySelector('#desk-out').textContent.includes('₹'));
  }
  const p=await ctx.newPage(),q=await ctx.newPage();
  await dashboard(p);
  await dashboard(q);
  const save='#expense-form button[type=submit]';
  const count=()=>db.prepare('SELECT count(*) n FROM expenses').get().n;
  let lose=true;
  await p.route('**/api/finance/expenses',async route=>{
    if(route.request().method()==='POST'&&lose){
      lose=false;
      const response=await route.fetch();
      assert.equal(response.status(),201);
      await route.abort('failed');
    }else await route.continue();
  });
  await p.click('#desk-pay');
  async function dropConfirmation(){
    lose=true;
    await p.fill('#expense-amount','950');
    await p.click(save);
    await p.getByText('The reference is retained.',{exact:false}).waitFor();
  }
  await dropConfirmation();
  await p.fill('#expense-amount','950.00');
  await p.click(save);
  await p.waitForSelector('#expense-message .voucher-print');
  assert.equal(count(),1);
  await q.click('#home-cashbook summary');
  await q.waitForSelector('.cashbook-row');
  assert.match(await q.textContent('#desk-out'),/950/);

  await dropConfirmation();
  await p.reload();
  await p.click('#desk-pay');
  await p.waitForSelector('#expense-message .voucher-print');
  assert.equal(await p.isDisabled(save),true);
  assert.equal(count(),2);
  await p.getByText('Start a separate expense').click();
  assert.equal(await p.isEnabled(save),true);

  const day=await ctx.newPage();
  await day.clock.setFixedTime(new Date('2026-12-23T18:29:59Z'));
  await dashboard(day);
  const expense='#expense-form [name=business_date]';
  assert.equal(await day.inputValue(expense),'2026-12-23');
  async function rollover(date){
    await day.clock.setFixedTime(new Date(date));
    await day.click('#refresh-workspace');
    await day.waitForFunction(()=>document.querySelector('#refresh-message').textContent.includes('refreshed'));
  }
  await rollover('2026-12-23T18:30:01Z');
  for(const field of [expense,'#daily-close-form [name=business_date]','#cashbook-date'])
    assert.equal(await day.inputValue(field),'2026-12-24');
  await day.click('#desk-pay');
  await day.fill('#expense-amount','120');
  await rollover('2026-12-24T18:30:01Z');
  assert.equal(await day.inputValue(expense),'2026-12-24');
  assert.equal(await day.inputValue('#cashbook-date'),'2026-12-25');
  console.log('Expense retry, reload recovery, two desks and IST rollover passed');
}finally{
  await browser.close();
  server.close();
  db.close();
}
