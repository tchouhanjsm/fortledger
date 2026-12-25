import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {initializeDesktopOwner} from '../src/desktop-first-run.js';
import {loadPasswordRecord,verifyPassword} from '../src/auth.js';
import {openDatabase} from '../src/database.js';
import {updateStatus} from '../src/update-status.js';

const file=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('desktop owner setup creates the original seven-room database and password only once',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-installer-owner-'));
  const dbFile=path.join(root,'data','fortledger.sqlite');
  const authFile=path.join(root,'data','admin-auth.json');
  try{
    assert.throws(()=>initializeDesktopOwner('too-short',{databaseFile:dbFile,authFile}),/12–256/);
    assert.equal(fs.existsSync(dbFile),false);
    assert.equal(initializeDesktopOwner('synthetic-desktop-owner-password-123',
      {databaseFile:dbFile,authFile}).created,true);
    assert.equal(verifyPassword('synthetic-desktop-owner-password-123',
      loadPasswordRecord(authFile)),true);
    const db=openDatabase(dbFile);
    try{assert.equal(db.prepare('SELECT COUNT(*) n FROM rooms WHERE active=1').get().n,7);}
    finally{db.close();}
    const digest=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    const oldDb=digest(dbFile),oldAuth=digest(authFile);
    assert.throws(()=>initializeDesktopOwner('another-synthetic-password-123',
      {databaseFile:dbFile,authFile}),/Refusing/);
    assert.equal(digest(dbFile),oldDb);
    assert.equal(digest(authFile),oldAuth);
    fs.rmSync(authFile);
    assert.throws(()=>initializeDesktopOwner('a-password-with-missing-original-hash',
      {databaseFile:dbFile,authFile}),/Refusing/);
    assert.equal(digest(dbFile),oldDb);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('fresh setup failures before publication leave no half-ledger and can safely retry',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-setup-failure-'));
  const target=path.join(root,'data'),databaseFile=path.join(target,'fortledger.sqlite'),
    authFile=path.join(target,'admin-auth.json');
  const password='synthetic-fresh-owner-password';
  try{
    fs.mkdirSync(target); // Windows may already have an empty data directory
    assert.throws(()=>initializeDesktopOwner(password,{databaseFile,authFile,
      writePassword(){throw new Error('injected credential-write failure');}}),/injected/);
    assert.deepEqual(fs.readdirSync(target),[]);
    assert.throws(()=>initializeDesktopOwner(password,{databaseFile,authFile,
      publishDirectory(){throw new Error('injected publication failure');}}),/injected/);
    assert.equal(fs.existsSync(databaseFile),false);
    assert.equal(fs.existsSync(authFile),false);
    const entry=new URL('../src/desktop-first-run.js',import.meta.url).href;
    // Terminate the actual subprocess after all staged files have been written
    // and verified, without allowing JavaScript finally blocks to run.
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      `import {initializeDesktopOwner} from ${JSON.stringify(entry)};
      initializeDesktopOwner('synthetic-interrupted-password',{
        databaseFile:${JSON.stringify(databaseFile)},authFile:${JSON.stringify(authFile)},
        publishDirectory(){process.exit(73);}
      });`],{encoding:'utf8'});
    assert.equal(child.status,73,child.stderr);
    assert.equal(fs.existsSync(databaseFile),false);
    assert.equal(fs.existsSync(authFile),false);
    const abandoned=fs.readdirSync(root).find(x=>x.startsWith('.fortledger-first-run-'));
    assert.ok(abandoned);
    const interrupted=path.join(root,abandoned,'admin-auth.json');
    const before=fs.readFileSync(interrupted);
    const result=initializeDesktopOwner(password,{databaseFile,authFile});
    assert.equal(result.created,true);
    assert.equal(verifyPassword(password,loadPasswordRecord(authFile)),true);
    assert.deepEqual(fs.readFileSync(interrupted),before);
    assert.equal(verifyPassword('synthetic-interrupted-password',loadPasswordRecord(authFile)),false);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('concurrent live data appearing before publication is preserved',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-setup-race-'));
  const target=path.join(root,'data'),databaseFile=path.join(target,'fortledger.sqlite'),
    authFile=path.join(target,'admin-auth.json');
  try{
    assert.throws(()=>initializeDesktopOwner('synthetic-fresh-owner-password',{databaseFile,authFile,
      publishDirectory(stage,destination){
        fs.mkdirSync(destination);
        fs.writeFileSync(databaseFile,'existing hotel data');
        fs.renameSync(stage,destination);
      }}));
    assert.equal(fs.readFileSync(databaseFile,'utf8'),'existing hotel data');
    assert.equal(fs.existsSync(authFile),false);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('owner first-run never touches a credential-only, WAL-only or unknown live directory',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fortledger-setup-unknown-'));
  const target=path.join(root,'data'),databaseFile=path.join(target,'fortledger.sqlite'),
    authFile=path.join(target,'admin-auth.json');
  try{
    fs.mkdirSync(target);
    for(const name of ['admin-auth.json','fortledger.sqlite-wal','unrecognized-record']){
      const file=path.join(target,name),original=Buffer.from('preserve '+name);
      fs.writeFileSync(file,original);
      assert.throws(()=>initializeDesktopOwner('synthetic-fresh-owner-password',{databaseFile,authFile}),/Refusing/);
      assert.deepEqual(fs.readFileSync(file),original);
      assert.equal(fs.existsSync(databaseFile),false);
      fs.unlinkSync(file);
    }
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('installer-managed owner update screen is explicit, read-only and does not call Git',async()=>{
  const old=process.env.FORTLEDGER_DESKTOP_INSTALLER;
  process.env.FORTLEDGER_DESKTOP_INSTALLER='1';
  try{
    const state=await updateStatus({platform:'win32',
      installerStatus:async()=>({platform:'windows',state:'installer_managed',available:false,
        message:'This Windows installation uses a desktop installer'}),
      run:async()=>{throw Error('Git must not be called in bundled installer');}});
    assert.equal(state.platform,'windows');
    assert.equal(state.state,'installer_managed');
    assert.equal(state.available,false);
    assert.match(state.message,/desktop installer/);
  }finally{
    if(old===undefined)delete process.env.FORTLEDGER_DESKTOP_INSTALLER;
    else process.env.FORTLEDGER_DESKTOP_INSTALLER=old;
  }
});
test('Windows desktop package intentionally ships Node, native SQLite, exact app, and no hotel data',()=>{
  const builder=file('scripts/build-windows-installer.ps1');
  const iss=file('installers/FortLedger.iss');
  const launcher=file('scripts/windows-desktop-launcher.cs');
  const guard=file('scripts/windows-installer-guard.ps1');
  const workflow=file('.github/workflows/windows-installer.yml');
  assert.match(builder,/npm\.cmd ci --prefix \$stage --omit=dev/);
  assert.match(builder,/better_sqlite3\.node/);
  assert.match(builder,/node\.exe/);
  assert.match(builder,/windows-desktop-package-smoke\.mjs/);
  assert.match(builder,/ISCC\.exe/);
  assert.doesNotMatch(builder,/Copy-Item.+data|Copy-Item.+admin-auth|Copy-Item.+\.env/i);
  assert.match(iss,/PrivilegesRequired=lowest/);
  assert.match(iss,/DefaultDirName=\{localappdata\}\\Programs\\FortLedger/);
  assert.match(iss,/Name: "\{autodesktop\}\\FortLedger"/);
  assert.match(iss,/Name: "\{autoprograms\}\\FortLedger"/);
  assert.match(iss,/UninstallDisplayIcon=\{app\}\\FortLedger\.exe/);
  assert.match(iss,/PrepareToInstall/);
  assert.match(guard,/Get-NetTCPConnection -LocalPort 3000/);
  assert.match(guard,/local-backup-settings\.json/);
  assert.match(guard,/& \$Runtime .*\$Checkpoint \$live \$folder/);
  assert.match(launcher,/NotifyIcon/);
  assert.match(launcher,/FIRST RUN|FirstRun\(\)/);
  assert.match(launcher,/FORTLEDGER_DESKTOP_QUIT/);
  assert.match(launcher,/RedirectStandardInput/);
  assert.doesNotMatch(launcher+guard+iss,/git reset --hard|git clean -fd|taskkill|Stop-Process|Process\.Kill\(/i);
  assert.match(workflow,/runs-on: windows-latest/);
  assert.match(workflow,/upload-artifact/);
});

test('installer automatically verifies a paired local checkpoint before copying program files',()=>{
  const iss=file('installers/FortLedger.iss');
  const guard=file('scripts/windows-installer-guard.ps1');
  const checkpoint=file('scripts/windows-installer-checkpoint.mjs');
  const smoke=file('scripts/windows-installer-install-smoke.ps1');
  assert.match(iss,/ExtractTemporaryFile\('node\.exe'\)/);
  assert.match(iss,/ExtractTemporaryFile\('windows-installer-checkpoint\.mjs'\)/);
  assert.match(iss,/Result := String\(Diagnostic\)/);
  assert.match(guard,/DataProtectionScope\]::CurrentUser/);
  assert.match(guard,/FileMode\]::CreateNew/);
  assert.match(guard,/if \(\$LASTEXITCODE -ne 0\)/);
  assert.match(checkpoint,/DatabaseSync\(dbFile,\{readOnly:true\}\)/);
  assert.match(checkpoint,/await backup\(source,sqlite\)/);
  assert.match(checkpoint,/validate\(verified\)/);
  assert.match(checkpoint,/restoredOwner\.equals\(owner\)/);
  assert.match(smoke,/Automatic same-PC checkpoint upgrade failed/);
  assert.match(smoke,/Reinstall did not create a new verified checkpoint/);
  assert.doesNotMatch(guard+iss,/taskkill|Stop-Process|Remove-Item|git reset --hard|skip-backup/i);
});

test('any existing ledger requires checkpoint even when old program files were uninstalled',()=>{
  const guard=file('scripts/windows-installer-guard.ps1');
  assert.match(guard,/if \(\$dbExists\) \{/);
  assert.match(guard,/if \(\$dbExists -xor \$authExists\)/);
  assert.match(guard,/& \$Runtime .*\$Checkpoint \$live \$folder/);
  assert.match(guard,/Existing local backup key cannot be unlocked/);
  assert.doesNotMatch(guard,/if \(\$dbExists -and \(Test-Path/);
  assert.doesNotMatch(guard,/Import-FortLedgerBackupSettings|Join-Path \$InstallDirectory 'node.exe'/);
});

test('launcher exposes a safe read-only startup diagnostic without depending on a running server',()=>{
  const launcher=file('scripts/windows-desktop-launcher.cs');
  assert.match(launcher,/menu\.Items\.Add\("Copy startup diagnostic"/);
  assert.match(launcher,/ShowStartupProblem\("FortLedger startup blocked"\)/);
  assert.match(launcher,/ShowStartupProblem\("FortLedger server did not start"\)/);
  assert.match(launcher,/ShowStartupProblem\("FortLedger restart blocked"\)/);
  assert.match(launcher,/Clipboard\.SetText\(StartupDiagnostic\(\)\)/);
  assert.match(launcher,/case "LIVE_PAIR_CHECK":/);
  assert.match(launcher,/case "PORT_BUSY":/);
  assert.match(launcher,/case "LAN_CONFIG":/);
  assert.match(launcher,/case "SERVER_EXITED":/);
  assert.match(launcher,/case "LOCAL_HEALTH_TIMEOUT":/);
  assert.match(launcher,/backupSettingsStatus="UNAVAILABLE"/);
  const diagnostic=launcher.slice(launcher.indexOf('private string StartupDiagnostic()'),
    launcher.indexOf('private void Launch()'));
  assert.doesNotMatch(diagnostic,/ex\.Message|StandardError|StandardOutput|passphrase_dpapi|File\.ReadAllText|Process\.Start|\.Kill\(/);
  assert.match(diagnostic,/not a recovery check/);
  assert.match(diagnostic,/Do not erase hotel data or reset passwords/);
  const guide=file('docs/WINDOWS_DESKTOP_INSTALLER.md');
  assert.match(guide,/Copy startup diagnostic/);
  assert.match(guide,/phone certificates and firewall restrictions are unchanged/);
});

test('packaged restart smoke exercises a synthetic blocked startup without claiming a verified GUI restart',()=>{
  const smoke=file('scripts/windows-desktop-package-smoke.mjs');
  const launcher=file('scripts/windows-desktop-launcher.cs');
  assert.match(smoke,/Object\.entries\(process\.env\)\.filter/);
  assert.match(smoke,/startsWith\('FORTLEDGER_'\)/);
  assert.match(smoke,/blocker\.listen\(3000,'127\.0\.0\.1'/);
  assert.match(smoke,/nativeProbe\(false\)/);
  assert.match(smoke,/failed\.code,1/);
  assert.match(smoke,/digest\(authFile\),ownerDigest/);
  assert.match(smoke,/const reopenedCookie=await ownerLogin\(\)/);
  assert.match(smoke,/snapshot\(reopenedCookie\),before/);
  assert.match(smoke,/integrity_check/);
  assert.match(smoke,/foreign_key_check/);
  assert.match(smoke,/NOT VERIFIED: unattended native GUI restart or physical hotel-device recovery/);
  assert.match(launcher,/FortLedger is attempting to reopen the preserved application/);
  assert.match(launcher,/Wait for the login screen/);
  assert.doesNotMatch(launcher,/Your existing app was restarted/);
});
