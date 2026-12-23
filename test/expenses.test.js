import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {listExpenses,recordExpense} from '../src/expenses.js';
import {randomUUID} from 'node:crypto';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {dailyCollections,dailyCashbook} from '../src/daily-collections.js';

test('expenses are immutable, actor-attributed and request retries cannot double-spend',async()=>{
  const db=openDatabase(':memory:');
  const server=createApp(db).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const json=async(path,method='GET',body)=>{
    const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
  };
  try{
    const request_id=randomUUID(),expense={business_date:'2026-12-02',category:'housekeeping',amount:350,department:'hotel',
      method:'cash',payee:'Synthetic vendor',note:'Test supply purchase',request_id};
    const first=await json('/api/finance/expenses','POST',expense);
    assert.equal(first.status,201);
    assert.equal(first.data.department,'hotel');
    assert.equal((await json('/api/finance/expenses','POST',{...expense,department:'restaurant'})).status,400);
    assert.equal((await json('/api/finance/expenses','POST',{...expense,request_id:randomUUID(),department:'invalid'})).status,400);
    const retry=await json('/api/finance/expenses','POST',expense);
    assert.equal(retry.status,200);
    assert.equal(retry.data.id,first.data.id);
    assert.equal(retry.data.already_recorded,true);
    assert.equal((await json('/api/finance/expenses?date=2026-12-02')).data.length,1);
    assert.equal((await json('/api/finance/expenses','POST',{...expense,amount:400})).status,400);
    assert.equal((await json('/api/finance/expenses','POST',{...expense,request_id:randomUUID(),amount:-1})).status,400);
    const report=dailyCollections(db,'2026-12-02');
    assert.equal(report.expenses_paid_paise,35000);
    assert.equal(report.net_collections_paise,0);
    assert.equal(report.net_cash_movement_paise,-35000);
    assert.equal(report.by_method.cash.expense_paise,35000);
    const events=(await json('/api/audit/expense/'+first.data.id)).data;
    assert.equal(events.length,1);
    assert.equal(events[0].actor_username,'owner');
    assert.equal(events[0].details.amount_paise,35000);
    assert.equal(events[0].details.department,'hotel');
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
test('expense writes are restricted to manager and owner, never restaurant cashier',async()=>{
  const db=openDatabase(':memory:');
  createStaff(db,{username:'cashier22',display_name:'Cashier',role:'cashier',password:'synthetic-cashier-pass-123'});
  createStaff(db,{username:'manager22',display_name:'Manager',role:'manager',password:'synthetic-manager-pass-123'});
  const server=createApp(db,{authRecord:createPasswordRecord('synthetic-owner-pass-123')}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const login=async(username,password)=>{
    const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username,password})});
    assert.equal(response.status,200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  try{
    const cashier=await login('cashier22','synthetic-cashier-pass-123');
    const manager=await login('manager22','synthetic-manager-pass-123');
    const body={business_date:'2026-12-02',category:'supplies',amount:100,method:'upi',request_id:randomUUID()};
    const post=cookie=>fetch(base+'/api/finance/expenses',{method:'POST',
      headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
    assert.equal((await post(cashier)).status,403);
    assert.equal((await fetch(base+'/api/finance/expenses?date=2026-12-02',{headers:{Cookie:cashier}})).status,403);
    assert.equal((await post(manager)).status,201);
    assert.equal((await fetch(base+'/api/finance/expenses?date=2026-12-02',{headers:{Cookie:manager}})).status,200);
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});

test('existing v13 expenses remain unassigned and replay safely alongside classified vouchers',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-expenses-'));
  const file=path.join(root,'ledger.sqlite');
  const actor={id:1,username:'owner',role:'owner'};
  const legacy={business_date:'2026-12-02',category:'supplies',amount:250,
    method:'cash',payee:'Synthetic vendor',request_id:randomUUID()};
  let db;
  try{
    db=openDatabase(file);
    db.exec('ALTER TABLE expenses DROP COLUMN department');
    db.prepare(`INSERT INTO expenses (business_date,category,amount_paise,method,payee,request_id,actor_username)
      VALUES(?,?,25000,?,?,?,?)`).run(legacy.business_date,legacy.category,legacy.method,legacy.payee,
      legacy.request_id,actor.username);
    const before=dailyCollections(db,legacy.business_date);
    db.close();
    db=openDatabase(file);
    assert.equal(db.pragma('user_version',{simple:true}),13);
    assert.deepEqual(dailyCollections(db,legacy.business_date),before);
    const retry=recordExpense(db,legacy,actor);
    assert.equal(retry.already_recorded,true);
    assert.equal(retry.department,'unassigned');
    for(const department of ['restaurant','hotel','shared']){
      recordExpense(db,{...legacy,department,request_id:randomUUID()},actor);
    }
    db.close();
    db=openDatabase(file);
    const entries=listExpenses(db,legacy.business_date);
    assert.deepEqual(entries.map(e=>e.department),['shared','hotel','restaurant','unassigned']);
    const rows=dailyCashbook(db,legacy.business_date);
    assert.equal(rows.length,4);
    for(const entry of entries){
      const row=rows.find(x=>x.source_id===entry.id);
      assert.equal(row.department,entry.department);
      assert.equal(row.signed_paise,-25000);
    }
    assert.equal(dailyCollections(db,legacy.business_date).expenses_paid_paise,100000);
  }finally{
    if(db?.open)db.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
