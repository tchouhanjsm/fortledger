import fs from 'node:fs';
import path from 'node:path';
import {authPath,databasePath} from './data-paths.js';
import {loadPasswordRecord} from './auth.js';
import {backupFreshness} from './backup-freshness.js';
import {verifyEncryptedBackupFile,verifyEncryptedCredentialCompanion} from './encrypted-backups.js';

const MATCH=/^fortledger-.*\.flbk$/;

/** Explicit owner-triggered verification. The normal lightweight dashboard
 * only reports file freshness; this decrypts a copy into an isolated scratch
 * database and checks SQLite integrity without touching the live ledger.
 * Never return directory names, guest details or passphrases to the browser. */
export function verifyLocalBackupHealth({
  env=process.env,now=new Date(),auth=authPath(env),live=databasePath(env),
  restore=verifyEncryptedBackupFile
}={}){
  const basic=backupFreshness({env,now});
  const result={state:basic.state,configured:!['unconfigured','invalid'].includes(basic.state),
    recent:basic.state==='recent',restorable:false,owner_auth_present:false,
    independent_drive:false,owner_credential_recoverable:false,owner_credential_matches_local:false,
    owner_login_verified:false,detail:basic.detail};
  if(basic.state!=='recent')return result;
  try{
    const root=fs.realpathSync(env.FORTLEDGER_BACKUP_DIR);
    const databaseDir=path.dirname(path.resolve(live));
    const disk=path.parse(root).root.toLowerCase(),dbDisk=path.parse(databaseDir).root.toLowerCase();
    const different=process.platform==='win32'?
      path.win32.parse(root).root.toLowerCase()!==path.win32.parse(databaseDir).root.toLowerCase():
      disk!==dbDisk;
    result.independent_drive=different;
    result.owner_auth_present=fs.existsSync(auth);
    let currentOwner=null;
    try{currentOwner=loadPasswordRecord(auth);}catch{/* Invalid local owner file never passes the recovery gate. */}
    const options=fs.readdirSync(root,{withFileTypes:true})
      .filter(x=>x.isFile()&&MATCH.test(x.name))
      .map(x=>{const file=path.join(root,x.name);return {file,mtime:fs.statSync(file).mtimeMs};})
      .sort((a,b)=>b.mtime-a.mtime);
    if(!options.length)throw new Error('No encrypted file');
    const validated=restore(options[0].file,env.FORTLEDGER_BACKUP_PASSPHRASE);
    if(validated?.rooms!==7)throw new Error('Room inventory mismatch');
    const ownerArtifact=verifyEncryptedCredentialCompanion(
      options[0].file,env.FORTLEDGER_BACKUP_PASSPHRASE,{expectedOwner:currentOwner});
    result.restorable=true;
    result.owner_credential_recoverable=ownerArtifact.verified;
    result.owner_credential_matches_local=ownerArtifact.matches_local===true;
    result.state=result.independent_drive&&result.owner_auth_present&&
      result.owner_credential_matches_local?'verified':'attention';
    result.detail=result.state==='verified'?
      'Latest encrypted SQLite and matching original owner credential decrypted and validated. Actual owner login and replacement-device recovery remain untested.':
      result.owner_credential_matches_local?
      'Local encrypted ledger and matching owner credential passed artifact recovery checks. Actual owner login and independent disaster recovery remain pending; a compatible routine update can use local protection.':
      ownerArtifact.verified?
      'Backup SQLite and a valid encrypted owner credential recovered, but the credential could not be matched to the current owner. Preserve the original login and verify a matching backup before updating.':
      'Backup SQLite passed integrity checks, but a recoverable original owner credential is missing. Preserve the original login and check backup protection.';
  }catch{
    result.state='failed';
    result.restorable=false;
    result.owner_credential_recoverable=false;
    result.owner_credential_matches_local=false;
    result.detail='Latest encrypted backup could not be independently decrypted and validated. Do not install updates until a verified backup exists.';
  }
  return result;
}
