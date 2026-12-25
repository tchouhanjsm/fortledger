import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const stage=process.argv[2];
if(process.platform!=='win32'||!stage||!fs.existsSync(path.join(stage,'FortLedger.exe')))
  throw new Error('Packaged Windows app with compiled native launcher is required');
const node=path.join(stage,'node.exe');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-bundled-ci-'));
const data=path.join(root,'data');
const dbFile=path.join(data,'fortledger.sqlite'),authFile=path.join(data,'admin-auth.json');
const password='synthetic-bundled-owner-password-123';
const base='http://127.0.0.1:3000';
// Clear inherited app data/credential/backup/printing overrides. This test
// must only touch its new disposable data directory and loopback listener.
const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('FORTLEDGER_'))),
  FORTLEDGER_DATA_DIR:data,FORTLEDGER_DESKTOP_INSTALLER:'1',
  FORTLEDGER_HOST:'127.0.0.1',PORT:'3000',FORTLEDGER_LAN_ENABLED:'0'};
let server=null,blocker=null;
const spawnChild=args=>spawn(node,args,{cwd:stage,env,stdio:['pipe','pipe','pipe']});
function observe(child){
  let stderr='';
  child.stdout.resume();
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1000);});
  const exited=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('exit',(code,signal)=>resolve({code,signal,stderr}));
  });
  return exited;
}
async function bounded(promise,label,ms=12000){
  let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error(label+' timed out')),ms);
  })]);}
  finally{clearTimeout(timer);}
}
async function run(script,input){
  const child=spawnChild([script]);
  const exited=observe(child);
  child.stdin.end(input||'');
  try{return await bounded(exited,script,30000);}
  catch(error){
    if(child.exitCode===null&&!child.killed){child.kill();await bounded(exited,'Synthetic child cleanup');}
    throw error;
  }
}
function nativeProbe(expected){
  // Invoke the actual compiled native methods without running the GUI or
  // mutating the CI Windows profile. No certificate bypass.
  const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',[
    "$ErrorActionPreference='Stop'",
    '$assembly=[Reflection.Assembly]::LoadFile($env:FORTLEDGER_SMOKE_LAUNCHER)',
    "$flags=[Reflection.BindingFlags]'Static,NonPublic'",
    "$program=$assembly.GetType('FortLedgerDesktop.Program',$true)",
    "$desktop=$assembly.GetType('FortLedgerDesktop.DesktopContext',$true)",
    "if($program.GetMethod('AppUrl',$flags).Invoke($null,$null) -ne 'http://127.0.0.1:3000/'){throw 'Desktop host must use loopback'}",
    "$actual=$desktop.GetMethod('Healthy',$flags).Invoke($null,$null)",
    "if($actual -ne $"+String(expected)+"){throw 'Compiled host readiness did not match the local authenticated endpoint'}"
  ].join(';')],{encoding:'utf8',timeout:15000,env:{...process.env,
    FORTLEDGER_SMOKE_LAUNCHER:path.resolve(stage,'FortLedger.exe')}});
  assert.equal(result.status,0,'Compiled native loopback probe failed: '+result.stderr);
}
async function start(){
  server=spawnChild(['src/server.js']);
  const exited=observe(server);
  let ready=false;
  for(let attempts=0;attempts<75;attempts++){
    if(server.exitCode!==null||server.signalCode!==null)break;
    try{
      const response=await fetch(base+'/api/auth/status',{signal:AbortSignal.timeout(500)});
      if(response.ok&&(await response.json()).enabled===true){ready=true;break;}
    }catch{}
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  if(!ready)throw new Error('Bundled localhost server did not become authenticated and ready');
  nativeProbe(true);
  return {exited};
}
async function stop(exited){
  server.stdin.write('FORTLEDGER_DESKTOP_QUIT\n');
  const stopped=await bounded(exited,'Desktop graceful shutdown');
  assert.equal(stopped.code,0,'Desktop quit must close the SQLite app cleanly');
  server=null;
}
async function call(url,method='GET',body,cookie){
  const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json',Origin:base,
    ...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(3000)});
  return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
}
async function ownerLogin(){
  assert.equal((await call('/api/bookings')).status,401,'Protected data must remain inaccessible before login');
  assert.equal((await call('/api/auth/login','POST',{username:'owner',password:'synthetic-wrong-owner-password'})).status,401);
  const result=await call('/api/auth/login','POST',{username:'owner',password});
  assert.equal(result.status,200,'Original synthetic owner credential must authenticate');
  assert.ok(result.cookie,'Owner session missing');
  return result.cookie;
}
function digest(file){return createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function checkIntegrity(){
  // Run SQLite checks with the actual bundled Node and native addon.
  // Explicitly readonly, never opens a working hotel or repairs anything.
  const checked=spawnSync(node,['-e',[
    "const DB=require('better-sqlite3');",
    "const db=new DB(process.argv[1],{readonly:true,fileMustExist:true});",
    "try{if(db.pragma('integrity_check',{simple:true})!=='ok'||db.pragma('foreign_key_check').length)process.exitCode=1;}",
    "finally{db.close();}"
  ].join(''),dbFile],{cwd:stage,env,encoding:'utf8',timeout:10000});
  assert.equal(checked.status,0,'Packaged SQLite integrity check failed');
}
try{
  const check=spawnSync(node,['src/desktop-startup-check.js'],{cwd:stage,env,encoding:'utf8',timeout:20000});
  assert.equal(check.status,0,'Bundled update startup check failed: '+check.stderr);
  assert.match(check.stdout,/FORTLEDGER_STARTUP_CHECK_OK/);
  assert.equal(fs.existsSync(data),false,'Startup check must leave the live data folder untouched');
  let result=await run('src/desktop-first-run.js',password+'\n');
  assert.equal(result.code,0,'First install failed: '+result.stderr);
  assert.equal(fs.existsSync(dbFile),true);
  assert.equal(fs.existsSync(authFile),true);
  result=await run('src/desktop-first-run.js',password+'\n');
  assert.notEqual(result.code,0,'An existing hotel ledger may never be reinitialized');
  let exited=(await start()).exited;
  const cookie=await ownerLogin();
  const bookingBody={guest_name:'Synthetic packaged restart',checkin:'2030-01-11',checkout:'2030-01-12',
    rooms_count:1,category:'Unassigned',meal_plan:'CP',nightly_rate:4500,amount_paid:1500,advance_method:'upi',
    request_id:randomUUID()};
  const booking=await call('/api/bookings','POST',bookingBody,cookie);
  assert.equal(booking.status,201,'Synthetic booking and initial advance did not save');
  const id=booking.data.id;
  const booked=await call('/api/bookings','GET',undefined,cookie);
  assert.equal(booked.status,200);
  const reviewedBooking=booked.data.find(row=>row.id===id);
  assert.match(reviewedBooking.edit_review_token,/^[a-f0-9]{64}$/);
  const invoice=await call('/api/bookings/'+id+'/proforma','POST',{expected_edit_token:reviewedBooking.edit_review_token,expected_actor_id:0},cookie);
  assert.equal(invoice.status,201);
  const day='2030-01-11';
  const financeDesk=await call('/api/finance/desk','GET',undefined,cookie);
  assert.equal(financeDesk.status,200,'Authenticated hotel date review did not load');
  const reviewed_host_date=financeDesk.data.report.business_date;
  assert.match(reviewed_host_date,/^\d{4}-\d{2}-\d{2}$/);
  const expenseBody={business_date:day,reviewed_host_date,acknowledge_other_date:day!==reviewed_host_date,
    category:'housekeeping',department:'hotel',amount:350,
    method:'cash',payee:'Synthetic restart vendor',request_id:randomUUID()};
  const expense=await call('/api/finance/expenses','POST',expenseBody,cookie);
  assert.equal(expense.status,201);
  async function snapshot(session){
    const routes=['/api/bookings','/api/bookings/'+id+'/payments','/api/invoices/'+invoice.data.id,
      '/api/finance/expenses?date='+day];
    const records=[];
    for(const route of routes){
      const response=await call(route,'GET',undefined,session);
      assert.equal(response.status,200);
      records.push(response.data);
    }
    return records;
  }
  const before=await snapshot(cookie);
  assert.equal(before[0].length,1);assert.equal(before[0][0].due_paise,300000);
  assert.equal(before[1].length,1);assert.equal(before[1][0].amount_paise,150000);
  assert.equal(before[3].length,1);assert.equal(before[3][0].amount_paise,35000);
  const ownerDigest=digest(authFile);
  await stop(exited);
  checkIntegrity();

  // Own only this CI fixture process/socket. A real occupied port is never
  // killed, rebound or reset. A 200 body cannot masquerade as authenticated readiness.
  blocker=http.createServer((_req,res)=>res.writeHead(200,{'Content-Type':'application/json'}).end('{"enabled":false}'));
  await new Promise((resolve,reject)=>{blocker.once('error',reject);blocker.listen(3000,'127.0.0.1',resolve);});
  nativeProbe(false);
  server=spawnChild(['src/server.js']);
  const failed=await bounded(observe(server),'Expected port-conflict startup failure');
  assert.equal(failed.code,1,'Bundled startup did not cleanly refuse the occupied port');
  assert.match(failed.stderr,/listener failed|EADDRINUSE/);
  server=null;
  assert.equal(digest(authFile),ownerDigest,'Failed startup changed original synthetic owner credential');
  checkIntegrity();
  await new Promise((resolve,reject)=>blocker.close(error=>error?reject(error):resolve()));
  blocker=null;

  // Explicit retry after the synthetic obstruction is resolved; not an
  // unattended restart or physical hotel acceptance claim.
  exited=(await start()).exited;
  const reopenedCookie=await ownerLogin();
  assert.deepEqual(await snapshot(reopenedCookie),before,'Recovered app changed saved booking, payment, invoice or expense records');
  assert.equal(digest(authFile),ownerDigest);
  // A retry of the original financial request after restart must not collect
  // another advance or create another expense.
  assert.equal((await call('/api/bookings','POST',bookingBody,reopenedCookie)).status,200);
  assert.equal((await call('/api/finance/expenses','POST',expenseBody,reopenedCookie)).status,200);
  assert.deepEqual(await snapshot(reopenedCookie),before);
  await stop(exited);
  checkIntegrity();
  console.log('PASS packaged runtime, native SQLite, owner-first-run, authenticated loopback and graceful quit');
  console.log('PASS synthetic port-conflict refusal, explicit restart, original owner login, saved record and retry integrity');
  console.log('NOT VERIFIED: unattended native GUI restart or physical hotel-device recovery');
}finally{
  if(blocker?.listening)await new Promise(resolve=>blocker.close(resolve));
  if(server&&server.exitCode===null&&!server.killed){
    // Only our disposable synthetic CI process; never target arbitrary port owners.
    const exited=new Promise(resolve=>server.once('exit',resolve));
    server.kill();await bounded(exited,'Synthetic server cleanup');
  }
  fs.rmSync(root,{recursive:true,force:true});
}
