import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {databasePath,authPath} from './data-paths.js';
import {openDatabase} from './database.js';
import {savePasswordRecord,loadPasswordRecord,verifyPassword} from './auth.js';

/** Used only by the local Windows desktop launcher's first-run password dialog.
 * The password arrives over PRIVATE stdin, never as command-line arguments,
 * environment variables, URLs, installer logs or GitHub content. */
function existingEntry(filename){
  try{return fs.lstatSync(filename);}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function verifyEmptyTarget(directory){
  const saved=existingEntry(directory);
  if(saved&&(!saved.isDirectory()||saved.isSymbolicLink()||fs.readdirSync(directory).length!==0))
    throw new Error('Hotel records or owner credentials may already exist. Refusing to replace the hotel data directory');
  return Boolean(saved);
}
function syncFile(filename){
  const fd=fs.openSync(filename,'r+');
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}

export function initializeDesktopOwner(password,{databaseFile=databasePath(),authFile=authPath(),
  dbOpen=openDatabase,writePassword=savePasswordRecord,publishDirectory=fs.renameSync}={}){
  if(typeof password!=='string'||password.length<12||password.length>256||
     /[\u0000-\u001f\u007f]/.test(password))
    throw new Error('The owner password must be 12–256 characters without control characters');

  databaseFile=path.resolve(databaseFile);authFile=path.resolve(authFile);
  const dataDir=path.dirname(databaseFile);
  if(path.dirname(authFile)!==dataDir||path.basename(databaseFile)!=='fortledger.sqlite'||
     path.basename(authFile)!=='admin-auth.json')
    throw new Error('First-run setup requires the standard hotel database and credential in one directory');
  // A partial pre-existing live pair is never interpreted as a failed setup.
  // Even a seemingly empty seven-room ledger could have real records or history.
  verifyEmptyTarget(dataDir);
  const parent=path.dirname(dataDir);
  fs.mkdirSync(parent,{recursive:true,mode:0o700});
  // Create both artifacts AWAY from the authoritative data path. A terminated
  // setup before publication may leave an abandoned fresh staging directory;
  // it cannot leave a live database without its original owner credentials.
  const stage=fs.mkdtempSync(path.join(parent,'.fortledger-first-run-'));
  const stagedDb=path.join(stage,'fortledger.sqlite');
  const stagedAuth=path.join(stage,'admin-auth.json');
  let published=false;
  try{
    const db=dbOpen(stagedDb);
    try{
      const rooms=db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE active=1').get().n;
      if(rooms!==7||db.pragma('integrity_check',{simple:true})!=='ok')
        throw new Error('Seven-room initialization verification failed');
      db.pragma('wal_checkpoint(TRUNCATE)');
    }finally{db.close();}
    writePassword(stagedAuth,password); // exclusive wx, only in the fresh stage
    if(!verifyPassword(password,loadPasswordRecord(stagedAuth)))
      throw new Error('Owner credential initialization verification failed');
    // Closed SQLite and credential are flushed before the namespace change.
    // Require precisely two files; never publish a database with WAL sidecars.
    const names=fs.readdirSync(stage).sort();
    if(names.join(',')!=='admin-auth.json,fortledger.sqlite')
      throw new Error('First-run staging contains unexpected files; refusing publication');
    syncFile(stagedDb);syncFile(stagedAuth);
    // Windows cannot replace an existing directory by rename. Remove only a
    // rechecked EMPTY target (never recursive). If another writer adds a file,
    // rmdir/rename fail closed rather than overwriting hotel records.
    if(verifyEmptyTarget(dataDir))fs.rmdirSync(dataDir);
    publishDirectory(stage,dataDir);
    published=true;
    return {created:true,rooms:7};
  }finally{
    // Only delete this invocation's private scratch data, never live files or
    // an abandoned prior stage. A failed fresh setup can be retried safely.
    if(!published)fs.rmSync(stage,{recursive:true,force:true});
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const password=fs.readFileSync(0,'utf8').replace(/\r?\n$/,'');
    initializeDesktopOwner(password);
    console.log('Owner credential and initial seven-room data created.');
  }catch(error){
    console.error('FIRST RUN BLOCKED:',error.message);
    process.exitCode=1;
  }
}
