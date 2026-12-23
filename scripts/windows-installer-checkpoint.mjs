// Incoming installer runtime only: no dependency on the old app or its npm modules.
// Uses the same FLBK01 authenticated format as the application's existing backups.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes,scryptSync,createCipheriv,createDecipheriv} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

function validate(file){
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version>13||version<0)throw Error('Unsupported hotel database schema; use a compatible installer.');
  if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||
     db.prepare('PRAGMA foreign_key_check').all().length)throw Error('SQLite integrity or relationship check failed.');
  for(const name of ['rooms','bookings','payments']){
   if(!db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?").get(name))
    throw Error('Required hotel table missing: '+name);
  }
  if(db.prepare('SELECT count(*) AS n FROM rooms').get().n!==7)throw Error('Unexpected hotel room inventory.');
  return version;
 }finally{db.close();}
}
function authBytes(file){
 const raw=fs.readFileSync(file),record=JSON.parse(raw.toString('utf8'));
 if(record?.version!==1||typeof record.salt!=='string'||!/^[a-f0-9]{32}$/.test(record.salt)||
   typeof record.hash!=='string'||!/^[a-f0-9]{128}$/.test(record.hash))throw Error('Original owner credentials are invalid.');
 return raw;
}
function seal(bytes,secret){
 const salt=randomBytes(16),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',scryptSync(secret,salt,32),iv);
 const data=Buffer.concat([cipher.update(bytes),cipher.final()]);
 return Buffer.concat([Buffer.from('FLBK01'),salt,iv,cipher.getAuthTag(),data]);
}
function unseal(bytes,secret){
 if(bytes.length<=50||bytes.subarray(0,6).toString()!=='FLBK01')throw Error('Invalid encrypted checkpoint.');
 const cipher=createDecipheriv('aes-256-gcm',scryptSync(secret,bytes.subarray(6,22),32),bytes.subarray(22,34));
 cipher.setAuthTag(bytes.subarray(34,50));
 return Buffer.concat([cipher.update(bytes.subarray(50)),cipher.final()]);
}
export async function prepareInstallerCheckpoint({live,folder,secret}){
 if(!path.isAbsolute(live)||!path.isAbsolute(folder)||typeof secret!=='string'||secret.length<16)
  throw Error('Automatic backup configuration unavailable.');
 const dbFile=path.join(live,'fortledger.sqlite'),authFile=path.join(live,'admin-auth.json');
 for(const file of [dbFile,authFile]){
  if(!fs.lstatSync(file).isFile())throw Error('Original hotel files must be regular files.');
 }
 if(!fs.lstatSync(folder).isDirectory()||fs.lstatSync(folder).isSymbolicLink())
  throw Error('Checkpoint destination is not a physical directory.');
 const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-installer-check-'));
 const sqlite=path.join(scratch,'snapshot.sqlite'),verified=path.join(scratch,'verified.sqlite');
 const stem=path.join(folder,'fortledger-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(8).toString('hex'));
 const authTarget=stem+'.flba',dbTarget=stem+'.flbk';
 const authTemp=authTarget+'.tmp',dbTemp=dbTarget+'.tmp';
 let complete=false;
 try{
  const owner=authBytes(authFile);
  const source=new DatabaseSync(dbFile,{readOnly:true});
  try{await backup(source,sqlite);}finally{source.close();}
  const schema=validate(sqlite);
  const snapshot=fs.readFileSync(sqlite);
  fs.writeFileSync(authTemp,seal(owner,secret),{flag:'wx',mode:0o600,flush:true});
  fs.writeFileSync(dbTemp,seal(snapshot,secret),{flag:'wx',mode:0o600,flush:true});
  const restored=unseal(fs.readFileSync(dbTemp),secret);
  const restoredOwner=unseal(fs.readFileSync(authTemp),secret);
  if(!restored.equals(snapshot)||!restoredOwner.equals(owner)||!authBytes(authFile).equals(owner))
   throw Error('Checkpoint differs from original ledger or owner credentials.');
  fs.writeFileSync(verified,restored,{flag:'wx',mode:0o600});
  if(validate(verified)!==schema)throw Error('Restored database schema differs from snapshot.');
  fs.renameSync(authTemp,authTarget);
  fs.renameSync(dbTemp,dbTarget); // Publish only a verified pair.
  complete=true;
  return {verified:true,schema,checkpoint:dbTarget};
 }finally{
  fs.rmSync(scratch,{recursive:true,force:true});
  fs.rmSync(authTemp,{force:true});fs.rmSync(dbTemp,{force:true});
  // Preserve incomplete artifacts for diagnosis; never delete older backups.
  if(!complete)console.error('Automatic checkpoint did not complete; program files must not be replaced.');
 }
}
// Windows may resolve a different drive-letter case or short path for the module.
if(process.argv[1] && fs.existsSync(process.argv[1]) &&
   fs.realpathSync.native(process.argv[1])===fs.realpathSync.native(fileURLToPath(import.meta.url))){
 try{
  await prepareInstallerCheckpoint({live:process.argv[2],folder:process.argv[3],secret:process.env.FORTLEDGER_BACKUP_PASSPHRASE});
  console.log('PASS: fresh paired encrypted installer checkpoint authenticated and SQLite restore verified.');
 }catch(error){console.error('FAIL: '+error.message);process.exitCode=1;}
}
