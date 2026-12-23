import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {authPath,databasePath} from './data-paths.js';
import {loadPasswordRecord} from './auth.js';
import {decryptBackupFile,decryptEncryptedCredentialCompanion} from './encrypted-backups.js';
import {restoreDatabase,validateBackup} from './restore.js';

function snapshotFingerprint(file){
  const db=new Database(file,{readonly:true,fileMustExist:true});
  try{
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all().map(x=>x.name);
    const hash=createHash('sha256');
    for(const table of tables){
      const name='"'+table.replaceAll('"','""')+'"';
      hash.update('TABLE:'+table+'\n');
      for(const row of db.prepare('SELECT * FROM '+name+' ORDER BY rowid').iterate()){
        const safe=Object.fromEntries(Object.entries(row).map(([k,v])=>[
          k,Buffer.isBuffer(v)?{blob:v.toString('base64')}:v
        ]));
        hash.update(JSON.stringify(safe)+'\n');
      }
    }
    return {tables:tables.length,hash:hash.digest('hex')};
  }finally{db.close();}
}

/** Rehearsal of the actual encrypted backup artifact, not a new local snapshot.
 * Both decrypted candidate and restored target are isolated in a private scratch
 * folder and destroyed after verification. The live DB is never opened for write. */
export function rehearseEncryptedRecovery({backup,passphrase,
  auth=authPath(),requireAuth=true,live=databasePath(),requireOwnerCompanion=true}={}){
  if(!backup||!path.isAbsolute(backup))throw new Error('Provide an absolute encrypted backup file path');
  if(!fs.existsSync(backup))throw new Error('Encrypted backup file not found');
  if(typeof passphrase!=='string'||passphrase.length<16)
    throw new Error('Encrypted backup passphrase is missing or invalid');
  if(requireAuth&&(!auth||!fs.existsSync(auth)))throw new Error('Administrator authentication file missing; recovery incomplete');
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-external-rehearsal-'));
  try{
    fs.chmodSync(scratch,0o700);
    const candidate=path.join(scratch,'candidate.sqlite');
    const target=path.join(scratch,'restored.sqlite');
    if(live&&(path.resolve(live)===candidate||path.resolve(live)===target))
      throw new Error('Recovery scratch location must not be the live database');
    const original=decryptBackupFile(backup,candidate,passphrase);
    const before=snapshotFingerprint(candidate);
    const restored=restoreDatabase(candidate,target,{confirm:true});
    const after=snapshotFingerprint(target);
    const inspected=validateBackup(target);
    // New snapshots carry an independently encrypted owner-password hash.
    // Old .flbk files remain readable but are explicitly incomplete for
    // replacement-device owner credential recovery.
    const recoveredAuth=path.join(scratch,'owner-credentials-from-artifact.json');
    let protectedOwner;
    try{protectedOwner=decryptEncryptedCredentialCompanion(backup,recoveredAuth,passphrase);}
    catch{throw new Error('Encrypted owner credential companion could not be authenticated or validated');}
    if(requireOwnerCompanion&&!protectedOwner)
      throw new Error('The encrypted owner credential companion is missing; this backup is incomplete');
    if(before.hash!==after.hash||before.tables!==after.tables||
      original.rooms!==restored.rooms||original.bookings!==inspected.bookings)
      throw new Error('Recovered SQLite content differs from authenticated backup');
    // A byte-identical copy of arbitrary bytes is not a usable login record.
    // Verify the copied hash format using the same loader as the actual app.
    // On the original host compare the artifact's recovered record to the
    // current local credential, so another valid hash cannot pass this gate.
    let authVerified=false,ownerMatchesLocal=null;
    if(auth&&fs.existsSync(auth)){
      const copy=path.join(scratch,'admin-auth.json');
      fs.copyFileSync(auth,copy,fs.constants.COPYFILE_EXCL);
      const digest=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      if(digest(copy)!==digest(auth))throw new Error('Administrator credential copy differs');
      let local;
      try{local=loadPasswordRecord(copy);if(!local)throw new Error();}
      catch{throw new Error('Administrator authentication record is missing or invalid');}
      authVerified=true;
      if(protectedOwner){
        const recovered=loadPasswordRecord(recoveredAuth);
        ownerMatchesLocal=recovered.version===local.version&&
          recovered.salt===local.salt&&recovered.hash===local.hash;
        if(!ownerMatchesLocal)
          throw new Error('Encrypted owner credential does not match the current owner; use the matching backup or review historical credentials separately');
      }
    }
    return {ok:protectedOwner&&(!requireAuth||authVerified),rooms:inspected.rooms,bookings:inspected.bookings,
      schema_tables:before.tables,sqlite_restored:true,admin_auth_copied:authVerified,
      owner_credential_recoverable:protectedOwner,owner_credential_matches_local:ownerMatchesLocal,
      owner_login_verified:false,
      disclaimer:'Isolated encrypted-artifact rehearsal only; no actual owner login, physical replacement device, external-drive independence or Windows restore certified'};

  }finally{fs.rmSync(scratch,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [, ,backup,option,...extra]=process.argv;
  const replacementDevice=option==='--replacement-device';
  try{
    if(extra.length||(option&&option!=='--require-owner-companion'&&!replacementDevice))
      throw new Error('Unknown recovery drill option');
    const result=rehearseEncryptedRecovery({
      backup,passphrase:process.env.FORTLEDGER_BACKUP_PASSPHRASE,
      requireOwnerCompanion:true,
      ...(replacementDevice?{auth:null,live:null,requireAuth:false}:{})
    });
    if(!result.ok)throw new Error('Complete owner credential recovery was not demonstrated');
    console.log('PASS: encrypted SQLite and owner credential artifacts recovered into isolated disposable storage.');
    console.log('Rooms:',result.rooms,'Bookings:',result.bookings,'Schema tables:',result.schema_tables);
    if(!replacementDevice)console.log('Local administrator credentials copied:',result.admin_auth_copied?'yes':'no');
    console.log('Original owner credential separately encrypted in this backup:',
      result.owner_credential_recoverable?'yes':'NO — retain independent owner-auth copy');
    console.log('Actual original owner login: NOT VERIFIED.');
    console.log('Not a physical replacement-device certification.');
  }catch(error){console.error('FAIL: encrypted recovery rehearsal:',error.message);process.exitCode=1;}
}
