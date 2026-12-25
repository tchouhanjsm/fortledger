import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';

const db=openDatabase(':memory:');
const server=createApp(db).listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
const page=await browser.newPage();
page.setDefaultTimeout(6000);
const home='http://127.0.0.1:'+server.address().port+'/#dashboard';
async function checkFields(selector){
  const issues=await page.locator(selector).evaluate(root=>{
    const visible=element=>element.getClientRects().length&&element.clientWidth;
    const fields=[...root.querySelectorAll('input:not([type=checkbox]),select,textarea,button')].filter(visible);
    const problems=[];
    const box=root.getBoundingClientRect();
    if(root.scrollWidth>root.clientWidth+1)problems.push('horizontal scroll');
    const name=el=>el.name||el.id||el.textContent.trim();
    fields.forEach((field,index)=>{
      const a=field.getBoundingClientRect();
      if(a.left<box.left-1||a.right>box.right+1||a.right>innerWidth+1||a.left<-1)
        problems.push(name(field)+' outside form');
      for(const other of fields.slice(index+1)){
        const b=other.getBoundingClientRect();
        const vertical=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
        if(vertical<=1)continue;
        if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1)
          problems.push(name(field)+' overlaps '+name(other));
        if(field.closest('label')&&other.closest('label')&&Math.abs(a.bottom-b.bottom)>1)
          problems.push(name(field)+' misaligned with '+name(other));
      }
    });
    return problems;
  });
  assert.deepEqual(issues,[],selector+' at '+page.viewportSize().width+'px '+issues.join(', '));
}
try{
  for(const width of [320,360,390,768,1024,1150,1180,1366,1920]){
    await page.setViewportSize({width,height:850});
    await page.goto(home);
    await page.waitForSelector('#desk-pay');
    if(width>=1180){
      const rows=await page.locator('.home-kpi').evaluateAll(nodes=>nodes.map(n=>n.offsetTop));
      assert.equal(new Set(rows).size,1);
    }
    await page.click('#desk-pay');
    await checkFields('#expense-form');
    await page.click('#desk-invoice');
    await checkFields('#invoice-form');
    await page.keyboard.press('Escape');
    await page.locator('#invoice-dialog').waitFor({state:'hidden'});
    await page.click('#home-primary');
    if(!await page.locator('#booking-extras').evaluate(el=>el.open))await page.click('#booking-extras summary');
    await checkFields('#booking-form');
    await page.keyboard.press('Escape');
  }
  // Compact viewport (also approximates a short landscape/keyboard area):
  // the actual focused input must be tappable above fixed mobile navigation.
  for(const [width,height] of [[360,480],[360,640],[390,844]]){
    await page.setViewportSize({width,height});
    await page.goto(home);await page.waitForSelector('#desk-pay');
    await page.click('#desk-pay');
    await page.waitForFunction(()=>{
      const field=document.querySelector('#expense-amount');
      const box=field.getBoundingClientRect();
      const nav=document.querySelector('#mobile-shortcuts').getBoundingClientRect();
      return document.activeElement===field&&box.top>=0&&box.bottom<=nav.top;
    });
    await page.click('#desk-invoice');
    assert.equal(await page.evaluate(()=>document.activeElement.name),'checkout');
    // Date controls may expose more than one native keyboard tab stop.
    const visited=[];
    for(let i=0;i<8;i++){
      visited.push(await page.evaluate(()=>document.activeElement.name));
      if(visited.at(-1)==='guest_name')break;
      await page.keyboard.press('Tab');
    }
    assert.ok(visited.includes('guest_name'),'Forward tab reaches guest from required checkout');
    await page.keyboard.press('Escape');
    await page.locator('#invoice-dialog').waitFor({state:'hidden'});
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto(home);
  for(const filter of ['in_house','arrivals','departures','outstanding']){
    await page.locator('#home-kpis button').nth(['in_house','arrivals','departures','outstanding'].indexOf(filter)).click();
    assert.equal(await page.inputValue('#booking-work-filter'),filter);
    await page.goto(home);
  }
  await page.click('#desk-invoice');
  await page.fill('#invoice-form [name=guest_name]','Synthetic unsaved proforma');
  for(const close of ['#close-invoice','#cancel-invoice','Escape']){
    if(close==='Escape')await page.keyboard.press('Escape');
    else await page.click(close);
    await page.click('#shizuka-confirm-cancel');
    assert.equal(await page.inputValue('#invoice-form [name=guest_name]'),'Synthetic unsaved proforma');
  }
  await page.click('#close-invoice');
  await page.click('#shizuka-confirm-approve');
  assert.equal(await page.isVisible('#invoice-dialog'),false);
  assert.equal(db.prepare('SELECT count(*) n FROM direct_proforma_drafts').get().n,0);
  console.log('PASS: reception field placement, dashboard shortcuts and unsaved proforma dismissal');
}finally{
  await browser.close();
  server.close();
  db.close();
}
