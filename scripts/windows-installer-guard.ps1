# Pre-copy installer safety gate. Runs BEFORE any program files can be updated.
# Existing hotel SQLite and administrator credentials are NEVER touched here.
param([Parameter(Mandatory=$true)][string]$InstallDirectory,
      [Parameter(Mandatory=$true)][string]$Checkpoint,
      [Parameter(Mandatory=$true)][string]$Runtime,
      [string]$DiagnosticFile='')
$ErrorActionPreference='Stop'
$live=Join-Path $env:LOCALAPPDATA 'FortLedger\data'
$db=Join-Path $live 'fortledger.sqlite'
$auth=Join-Path $live 'admin-auth.json'
try {
  $app=[IO.Path]::GetFullPath($InstallDirectory).TrimEnd('\')
  $protectedProfile=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'FortLedger')).TrimEnd('\')
  if ($app.Equals($protectedProfile,[StringComparison]::OrdinalIgnoreCase) -or
      $app.StartsWith($protectedProfile+'\',[StringComparison]::OrdinalIgnoreCase) -or
      $protectedProfile.StartsWith($app+'\',[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Program installation folder must be separate from the FortLedger hotel data and backup profile.'
  }
  if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
    $listeners=@(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) {
      # Task Manager may close the tray while leaving its Node server alive.
      # Diagnose the exact listener without killing a server mid-transaction.
      $owners=@($listeners | Select-Object -ExpandProperty OwningProcess -Unique |
        ForEach-Object {
          $ownerPid=[int]$_
          $processName='unknown'
          try { $processName=(Get-Process -Id $ownerPid -ErrorAction Stop).ProcessName }
          catch { }
          ('PID '+$ownerPid+' ('+$processName+')')
        })
      throw ('Port 3000 is still listening: '+($owners -join ', ')+
        '. Close FortLedger from the Windows system tray, not Task Manager. '+
        'If the tray was forcibly ended and a Node server remained, finish hotel work, '+
        'verify a recoverable backup, then restart Windows normally and run the installer '+
        'before reopening FortLedger. Never terminate unknown processes or bypass this guard.')
    }
  }
  $dbExists=Test-Path -LiteralPath $db -PathType Leaf
  $authExists=Test-Path -LiteralPath $auth -PathType Leaf
  if (((Test-Path -LiteralPath $db) -and -not $dbExists) -or
      ((Test-Path -LiteralPath $auth) -and -not $authExists) -or
      (-not $dbExists -and ((Test-Path -LiteralPath ($db+'-wal')) -or (Test-Path -LiteralPath ($db+'-shm'))))) {
    throw 'Existing hotel data path is incomplete or not a regular file. Do not initialize a replacement ledger.'
  }
  if ($dbExists -xor $authExists) {
    throw 'Hotel records and owner credentials are incomplete; stop and recover the original files.'
  }
  if ($dbExists) {
    # Existing data always gets a fresh checkpoint, even after uninstall or
    # a different program directory. Never depend on old executable files.
    $profile=Join-Path $env:LOCALAPPDATA 'FortLedger'
    $folder=Join-Path $profile 'local-backups'
    $keyFile=Join-Path $profile 'local-backup-settings.json'
    if (-not (Test-Path -LiteralPath $folder)) {
      New-Item -ItemType Directory -Path $folder -ErrorAction Stop | Out-Null
    }
    foreach($directory in @($profile,$live,$folder)){
      $item=Get-Item -LiteralPath $directory -Force
      if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Hotel data or automatic checkpoint folder is redirected; owner must inspect the original folders.'
      }
    }
    Add-Type -AssemblyName System.Security -ErrorAction Stop
    if (Test-Path -LiteralPath $keyFile) {
      try {
        $keyItem=Get-Item -LiteralPath $keyFile -Force
        if($keyItem.PSIsContainer -or ($keyItem.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid key file'}
        $saved=Get-Content -LiteralPath $keyFile -Raw | ConvertFrom-Json
        if ($saved.version -ne 1 -or -not $saved.passphrase_dpapi) { throw 'Invalid key format' }
        $sealed=[Convert]::FromBase64String([string]$saved.passphrase_dpapi)
        $clear=[Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        try {$env:FORTLEDGER_BACKUP_PASSPHRASE=[Text.Encoding]::UTF8.GetString($clear)}
        finally {[Array]::Clear($clear,0,$clear.Length)}
        if ($env:FORTLEDGER_BACKUP_PASSPHRASE.Length -lt 16) { throw 'Invalid key' }
      } catch {
        throw 'Existing local backup key cannot be unlocked on this Windows account. Sign into the original Windows account; do not delete the key or backups.'
      }
    } else {
      if (@(Get-ChildItem -LiteralPath $folder -File -Filter 'fortledger-*.flb*').Count -gt 0) {
        throw 'Local encrypted backups exist without their original key. Do not overwrite them; recover the original Windows backup settings.'
      }
      $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
      $random=New-Object byte[] 32
      try {
        $rng.GetBytes($random)
        $env:FORTLEDGER_BACKUP_PASSPHRASE=[Convert]::ToBase64String($random)
      } finally {$rng.Dispose();[Array]::Clear($random,0,$random.Length)}
      $bytes=[Text.Encoding]::UTF8.GetBytes($env:FORTLEDGER_BACKUP_PASSPHRASE)
      try {$sealed=[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)}
      finally {[Array]::Clear($bytes,0,$bytes.Length)}
      $json=@{version=1;passphrase_dpapi=[Convert]::ToBase64String($sealed)} | ConvertTo-Json -Compress
      $stream=[IO.File]::Open($keyFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
      try {
        $encoded=[Text.Encoding]::UTF8.GetBytes($json)
        $stream.Write($encoded,0,$encoded.Length)
        $stream.Flush($true)
      } finally {$stream.Dispose()}
    }
    if (-not (Test-Path -LiteralPath $Runtime -PathType Leaf) -or
        -not (Test-Path -LiteralPath $Checkpoint -PathType Leaf)) {
      throw 'Installer recovery runtime missing. Download only a complete verified installer.'
    }
    $env:NODE_OPTIONS=$null
    $output=& $Runtime --disable-warning=ExperimentalWarning $Checkpoint $live $folder 2>&1
    if ($LASTEXITCODE -ne 0) {
      throw ('Automatic encrypted checkpoint failed. No program files were replaced. '+($output -join ' '))
    }
    if ($output -notcontains 'PASS: fresh paired encrypted installer checkpoint authenticated and SQLite restore verified.') {
      throw 'The backup helper did not confirm a verified restore. Keep your hotel data and keys. Retry with a complete installer.'
    }
    # Separate-drive disaster recovery is still recommended, not a routine
    # same-PC installer prerequisite. The fresh paired restore above is mandatory.
  }
  exit 0
}catch{
  $diagnostic='INSTALLER BLOCKED: '+$_.Exception.Message
  # The temporary installer error report has only operational blockers,
  # never passwords, PDF contents, guest data, DB mutations, or PIDs of
  # unrelated processes beyond the owner of the blocked listening port.
  if ($DiagnosticFile) {
    try { [IO.File]::WriteAllText($DiagnosticFile,$diagnostic,[Text.Encoding]::ASCII) }
    catch { }
  }
  Write-Error $diagnostic
  exit 1
}finally{
  $env:FORTLEDGER_BACKUP_PASSPHRASE=$null
  $env:FORTLEDGER_BACKUP_DIR=$null
}
