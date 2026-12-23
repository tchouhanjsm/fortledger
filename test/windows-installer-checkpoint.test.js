import {execFileSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/database.js';
import {savePasswordRecord} from '../src/auth.js';
import {decryptBackupFile,decryptEncryptedCredentialCompanion} from '../src/encrypted-backups.js';
import {prepareInstallerCheckpoint} from '../scripts/windows-installer-checkpoint.mjs';

test('automatic installer checkpoint contains current WAL-backed records and exact original owner credentials in the existing recovery format',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fl-installer-checkpoint-test-'));
 const live=path.join(root,'data'),folder=path.join(root,'local-backups');
 fs.mkdirSync(live);fs.mkdirSync(folder);
 const source=path.join(live,'fortledger.sqlite'),auth=path.join(live,'admin-auth.json');
 const secret='synthetic-local-backup-secret-123';
 let db;
 try{
  db=openDatabase(source);
  savePasswordRecord(auth,'synthetic-owner-password-123');
  db.prepare("INSERT INTO bookings(guest_name,checkin,checkout,rooms_count,category,nightly_rate_paise,status) VALUES('Synthetic WAL guest','2027-04-02','2027-04-03',1,'Unassigned',400000,'reserved')").run();
  const before=fs.readFileSync(auth);
  const result=await prepareInstallerCheckpoint({live,folder,secret});
  assert.equal(result.verified,true);
  assert.equal(result.schema,13);
  const restored=path.join(root,'restored.sqlite'),owner=path.join(root,'owner.json');
  assert.equal(decryptBackupFile(result.checkpoint,restored,secret).bookings,1);
  assert.equal(decryptEncryptedCredentialCompanion(result.checkpoint,owner,secret),true);
  assert.deepEqual(fs.readFileSync(owner),before);
  assert.deepEqual(fs.readFileSync(auth),before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n,1);
  assert.equal(fs.readdirSync(folder).filter(n=>n.endsWith('.flbk')).length,1);
  const confirmation=execFileSync(process.execPath,['scripts/windows-installer-checkpoint.mjs',live,folder],
    {encoding:'utf8',env:{...process.env,FORTLEDGER_BACKUP_PASSPHRASE:secret}});
  assert.match(confirmation,/^PASS: fresh paired encrypted installer checkpoint authenticated and SQLite restore verified\./);
  assert.ok(fs.readFileSync('scripts/windows-installer-guard.ps1','utf8').includes(confirmation.trim()));
  assert.equal(fs.readdirSync(folder).filter(n=>n.endsWith('.flba')).length,2);
  fs.writeFileSync(auth,'broken');
  await assert.rejects(prepareInstallerCheckpoint({live,folder,secret}));
  assert.equal(fs.readdirSync(folder).filter(n=>n.endsWith('.flbk')).length,2);
 }finally{db?.close();fs.rmSync(root,{recursive:true,force:true});}
});
