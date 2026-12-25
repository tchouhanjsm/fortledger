import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/database.js';
import {createApp} from '../src/server.js';
import {createPasswordRecord} from '../src/auth.js';
import {createStaff} from '../src/staff.js';
import {saveDirectDraft,getDirectDraft,findDirectDraftRequest} from '../src/invoices.js';
import {createEncryptedBackup,decryptBackupFile} from '../src/encrypted-backups.js';
import {restoreDatabase,validateBackup} from '../src/restore.js';

const owner={id:0,username:'owner',role:'owner'};
const body={guest_name:'Synthetic private draft',bill_to:'Synthetic travel company',bill_to_address:'Synthetic address',
  checkin:'2027-03-01',checkout:'2027-03-03',advance:'4500.00',
  lines:[{description:'Heritage CP',rooms:'1',nights:'2',rate:'4500.00'}]};

test('new authenticated draft request resolves one current editable draft; actor scope, changed retries and version conflicts preserve originals',async()=>{
  const db=openDatabase(':memory:'),password='synthetic-direct-draft-recovery-password';
  for(const role of ['manager','frontdesk','cashier'])createStaff(db,{username:'draft-'+role,display_name:role,role,password});
  const server=createApp(db,{authRecord:createPasswordRecord(password)}).listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(cookie,path,method='GET',input)=>{
    const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
      body:input===undefined?undefined:JSON.stringify(input)});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0],cache:response.headers.get('cache-control')};
  };
  try{
    const login=async username=>(await request(null,'/api/auth/login','POST',{username,password})).cookie;
    const [manager,desk,cashier]=await Promise.all(['draft-manager','draft-frontdesk','draft-cashier'].map(login));
    const actor=(await request(manager,'/api/me')).data.id;
    const endpoint='/api/invoices/drafts',id=randomUUID(),create={request_id:id,expected_actor_id:actor,body};
    assert.equal((await request(manager,endpoint,'POST',{body})).status,400);
    assert.equal((await request(manager,endpoint,'POST',{...create,expected_actor_id:0})).status,409);
    const lookup=endpoint+'/request/'+id;
    assert.equal((await request(manager,lookup)).data.draft,null);
    const [first,second]=await Promise.all([request(manager,endpoint,'POST',create),request(manager,endpoint,'POST',create)]);
    assert.deepEqual([first.status,second.status].sort(),[200,201]);
    const issued=first.status===201?first.data:second.data;
    const replay=first.status===200?first.data:second.data;
    assert.equal(replay.id,issued.id);assert.equal(replay.already_recorded,true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM direct_proforma_drafts').get().n,1);
    const own=await request(manager,lookup);
    assert.equal(own.cache,'no-store');assert.deepEqual(own.data.draft,{id:issued.id,version:1,body});
    assert.equal((await request(desk,lookup)).data.draft,null);
    assert.equal((await request(cashier,lookup)).status,403);
    assert.equal((await request(desk,endpoint+'/'+issued.id)).status,200,'Existing draft sharing remains authorized independently');
    assert.equal((await request(manager,endpoint,'POST',{...create,body:{...body,advance:'4501.00'}})).status,409);
    assert.equal((await request(manager,endpoint,'POST',{...create,body:{...body,guest_name:'Changed guest'}})).status,409);
    const revised={...body,bill_to:'Explicit updated recipient'};
    const updated=await request(desk,endpoint,'POST',{id:issued.id,version:1,body:revised});
    assert.equal(updated.status,200);assert.equal(updated.data.version,2);
    assert.equal((await request(manager,endpoint,'POST',{id:issued.id,version:1,body})).status,409);
    const originalRetry=await request(manager,endpoint,'POST',create);
    assert.equal(originalRetry.status,200);assert.equal(originalRetry.data.already_recorded,true);
    assert.deepEqual(originalRetry.data.body,revised);assert.equal(originalRetry.data.version,2);
    assert.equal((await request(manager,endpoint,'POST',{...create,id:issued.id,version:2})).status,400);
    const legitimate=await request(manager,endpoint,'POST',{...create,request_id:randomUUID()});
    assert.equal(legitimate.status,201);assert.notEqual(legitimate.data.id,issued.id);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM direct_proforma_draft_requests').get().n,2);
    assert.deepEqual(db.prepare('PRAGMA table_info(direct_proforma_draft_requests)').all().map(x=>x.name),
      ['request_id','draft_id','actor_id','fingerprint']);
    for(const marker of db.prepare('SELECT * FROM direct_proforma_draft_requests').all()){
      assert.match(marker.fingerprint,/^[a-f0-9]{64}$/);
      assert.doesNotMatch(JSON.stringify(marker),/Synthetic private|Synthetic travel company/);
    }
    for(const table of ['bookings','payments','invoices','expenses'])assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
    assert.equal(db.prepare('SELECT last_number FROM invoice_sequence').get().last_number,0);
  }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});

test('additive v13 draft marker survives old schema startup, encrypted backup and separate restore with no version bump',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'fl-direct-draft-recovery-')),source=join(folder,'ledger.sqlite');
  const passphrase='synthetic-draft-backup-passphrase-123';
  let db,restored;
  try{
    db=openDatabase(source);
    db.exec('DROP TABLE direct_proforma_draft_requests');
    const legacy=saveDirectDraft(db,{body:{guest_name:'Legacy editable group'}});
    db.close();db=openDatabase(source);
    assert.deepEqual(getDirectDraft(db,legacy.id),legacy);
    const request_id=randomUUID(),created=saveDirectDraft(db,{request_id,expected_actor_id:0,body},{actor:owner,requireRequest:true});
    const marker=db.prepare('SELECT * FROM direct_proforma_draft_requests').get();
    assert.equal(db.pragma('user_version',{simple:true}),13);
    const backup=await createEncryptedBackup(db,join(folder,'backups'),passphrase);
    const decrypted=join(folder,'decrypted.sqlite'),target=join(folder,'restored.sqlite');
    decryptBackupFile(backup.file,decrypted,passphrase);
    assert.deepEqual(validateBackup(decrypted),{rooms:7,bookings:0});
    restoreDatabase(decrypted,target,{confirm:true});
    restored=openDatabase(target);
    assert.deepEqual(restored.prepare('SELECT * FROM direct_proforma_draft_requests').get(),marker);
    assert.deepEqual(findDirectDraftRequest(restored,request_id,owner),{id:created.id,version:1,body});
    assert.deepEqual(getDirectDraft(restored,legacy.id),legacy);
    assert.equal(restored.pragma('user_version',{simple:true}),13);
    assert.deepEqual(restored.pragma('foreign_key_check'),[]);
  }finally{restored?.close();db?.close();rmSync(folder,{recursive:true,force:true});}
});
