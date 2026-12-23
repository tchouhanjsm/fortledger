# CI ONLY: exercise the actual Inno Setup EXE against a disposable Windows profile.
# Does not use real hotel records or launch the GUI on an unattended runner.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Installer)
$ErrorActionPreference='Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows is required for installer integration test.' }
if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { throw 'Installer EXE was not built.' }
$root=Join-Path $env:TEMP ('fortledger-install-smoke-'+[guid]::NewGuid().ToString('N'))
$target=Join-Path $root 'InstalledApp'
New-Item -ItemType Directory -Path $root -Force | Out-Null
# A synthetic data marker demonstrates that uninstall never purges the separate
# hotel profile folder. No SQLite booking, invoice or password is created here.
$profileData=Join-Path $env:LOCALAPPDATA 'FortLedger\data'
New-Item -ItemType Directory -Path $profileData -Force | Out-Null
$marker=Join-Path $profileData ('installer-ci-sentinel-'+[guid]::NewGuid().ToString('N')+'.txt')
[IO.File]::WriteAllText($marker,'synthetic data separation sentinel')
$createdSynthetic=$false
$checkpointFolder=Join-Path $env:LOCALAPPDATA 'FortLedger\local-backups'
$checkpointKey=Join-Path $env:LOCALAPPDATA 'FortLedger\local-backup-settings.json'
$createdProtection=$false
try{
  Write-Host 'Installing Inno EXE silently into a disposable directory...' -ForegroundColor Cyan
  $argsToSetup=@('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART',('/DIR="'+$target+'"'))
  $install=Start-Process -FilePath $Installer -ArgumentList $argsToSetup -Wait -PassThru
  if ($install.ExitCode -ne 0) { throw ('Inno Setup install exited '+$install.ExitCode) }
  foreach($item in @('FortLedger.exe','node.exe','src\server.js','public\index.html',
      'node_modules\better-sqlite3\build\Release\better_sqlite3.node','unins000.exe')){
    if(-not (Test-Path -LiteralPath (Join-Path $target $item) -PathType Leaf)){
      throw ('Installed application file missing: '+$item)
    }
  }
  $startMenu=Join-Path ([Environment]::GetFolderPath('Programs')) 'FortLedger.lnk'
  $desktop=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'FortLedger.lnk'
  $startup=Join-Path ([Environment]::GetFolderPath('Startup')) 'FortLedger - Open local desk.lnk'
  if(Test-Path -LiteralPath $startup){throw 'Start at sign-in must be opt-in.'}
  foreach($shortcut in @($startMenu,$desktop)){
    if(-not (Test-Path -LiteralPath $shortcut -PathType Leaf)){
      throw ('Installer did not create the staff shortcut: '+$shortcut)
    }
    $shell=New-Object -ComObject WScript.Shell
    $link=$shell.CreateShortcut($shortcut)
    if ([IO.Path]::GetFullPath($link.TargetPath) -ne [IO.Path]::GetFullPath((Join-Path $target 'FortLedger.exe'))){
      throw 'Shortcut does not open the installed local FortLedger application.'
    }
  }
  # Synthetic only: prove actual installer upgrade and reinstall automatically
  # create a verified checkpoint without a separate drive or old program files.
  if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This destructive synthetic-profile test is CI-only.' }
  $live=Join-Path $profileData 'fortledger.sqlite'
  $ownerFile=Join-Path $profileData 'admin-auth.json'
  if ((Test-Path -LiteralPath $live) -or (Test-Path -LiteralPath $ownerFile)) {
    throw 'Unexpected pre-existing hotel data on CI runner; refusing synthetic upgrade test.'
  }
  if ((Test-Path -LiteralPath $checkpointFolder) -or (Test-Path -LiteralPath $checkpointKey)) {
    throw 'Unexpected pre-existing backup settings on CI runner.'
  }
  New-Item -ItemType Directory -Path $checkpointFolder | Out-Null
  $createdProtection=$true
  $env:FORTLEDGER_DATA_DIR=$profileData
  'synthetic-ci-only-owner-password-123' | & (Join-Path $target 'node.exe') (Join-Path $target 'src\\desktop-first-run.js')
  if ($LASTEXITCODE -ne 0) { throw 'Could not generate isolated synthetic hotel for upgrade guard test.' }
  $createdSynthetic=$true
  $beforeDb=(Get-FileHash -LiteralPath $live -Algorithm SHA256).Hash
  $beforeAuth=(Get-FileHash -LiteralPath $ownerFile -Algorithm SHA256).Hash
  $upgrade=Start-Process -FilePath $Installer -ArgumentList ($argsToSetup + '/TASKS=startatlogin') -PassThru -Wait
  if ($upgrade.ExitCode -ne 0) { throw ('Automatic same-PC checkpoint upgrade failed: '+$upgrade.ExitCode) }
  if(-not (Test-Path -LiteralPath $startup -PathType Leaf)){throw 'Missing sign-in shortcut after opting in.'}
  # The runner's TEMP can contain an 8.3 profile name. Use the same full
  # path comparison as the desktop shortcut, including after the upgrade.
  $startupLink=$shell.CreateShortcut($startup)
  $actualLauncher=[IO.Path]::GetFullPath($startupLink.TargetPath)
  $expectedLauncher=[IO.Path]::GetFullPath((Join-Path $target 'FortLedger.exe'))
  if($actualLauncher -ne $expectedLauncher -or -not (Test-Path -LiteralPath $actualLauncher -PathType Leaf)){
    throw "Sign-in shortcut must open the same local launcher. Expected $expectedLauncher, found $actualLauncher."
  }
  $pair=@(Get-ChildItem -LiteralPath $checkpointFolder -Filter 'fortledger-*.flbk' -File)
  if ($pair.Count -ne 1 -or -not (Test-Path -LiteralPath ([IO.Path]::ChangeExtension($pair[0].FullName,'.flba'))) -or -not (Test-Path -LiteralPath $checkpointKey)) {
    throw 'Installer did not publish a paired encrypted backup and sealed local key.'
  }
  if ((Get-FileHash -LiteralPath $live -Algorithm SHA256).Hash -ne $beforeDb -or
      (Get-FileHash -LiteralPath $ownerFile -Algorithm SHA256).Hash -ne $beforeAuth) {
    throw 'Installer upgrade changed synthetic hotel records or owner credentials.'
  }
  Write-Host 'PASS: actual upgrade automatically created a verified paired checkpoint without an external drive.'
  # An unreadable pre-existing key is a real blocker, not permission to reset it.
  $keyBytes=[IO.File]::ReadAllBytes($checkpointKey)
  try {
    [IO.File]::WriteAllText($checkpointKey,'invalid synthetic key')
    $blocked=Start-Process -FilePath $Installer -ArgumentList $argsToSetup -Wait -PassThru
    if ($blocked.ExitCode -eq 0) { throw 'Installer accepted an unreadable local key.' }
    if ((Get-Content -LiteralPath $checkpointKey -Raw) -ne 'invalid synthetic key') { throw 'Installer overwrote the unreadable key.' }
  } finally {[IO.File]::WriteAllBytes($checkpointKey,$keyBytes)}
  Write-Host 'Uninstalling program files while keeping profile data...' -ForegroundColor Cyan
  $uninstaller=Join-Path $target 'unins000.exe'
  $uninstall=Start-Process -FilePath $uninstaller -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') -PassThru -Wait
  if ($uninstall.ExitCode -ne 0) { throw 'Inno uninstall failed.' }
  if (-not (Test-Path -LiteralPath $marker -PathType Leaf) -or
      [IO.File]::ReadAllText($marker) -ne 'synthetic data separation sentinel') {
    throw 'Uninstall changed separate persistent hotel data — unsafe.'
  }
  if(Test-Path -LiteralPath $startup){throw 'Stale sign-in shortcut after uninstall.'}
  $reinstall=Start-Process -FilePath $Installer -ArgumentList $argsToSetup -PassThru -Wait
  if ($reinstall.ExitCode -ne 0) { throw ('Reinstall with preserved ledger failed: '+$reinstall.ExitCode) }
  if ((Get-FileHash -LiteralPath $live -Algorithm SHA256).Hash -ne $beforeDb -or
      (Get-FileHash -LiteralPath $ownerFile -Algorithm SHA256).Hash -ne $beforeAuth) {
    throw 'Reinstall changed original synthetic hotel data or credentials.'
  }
  if (@(Get-ChildItem -LiteralPath $checkpointFolder -Filter 'fortledger-*.flbk' -File).Count -ne 2) { throw 'Reinstall did not create a new verified checkpoint.' }
  $uninstall=Start-Process -FilePath (Join-Path $target 'unins000.exe') -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') -PassThru -Wait
  if ($uninstall.ExitCode -ne 0) { throw 'Final synthetic uninstall failed.' }
  Write-Host 'PASS: real installer upgraded, uninstalled and reinstalled with original ledger and login intact.' -ForegroundColor Green
}finally{
  if(Test-Path -LiteralPath $marker){Remove-Item -LiteralPath $marker -Force}
  if ($createdSynthetic) {
    foreach($candidate in @((Join-Path $profileData 'fortledger.sqlite'),
        (Join-Path $profileData 'admin-auth.json'))) {
      if(Test-Path -LiteralPath $candidate){Remove-Item -LiteralPath $candidate -Force}
    }
  }
  if ($createdProtection) {
    if(Test-Path -LiteralPath $checkpointFolder){Remove-Item -LiteralPath $checkpointFolder -Recurse -Force}
    if(Test-Path -LiteralPath $checkpointKey){Remove-Item -LiteralPath $checkpointKey -Force}
  }
  if(Test-Path -LiteralPath $root){Remove-Item -LiteralPath $root -Recurse -Force}
}
