# Phase 8 — Garh Jaisal operational handover (NOT production certification)

**Audience:** owner, local Windows technician, reception manager, cashier and accountant.
**Stage:** engineering alpha. Execute the steps with **synthetic data** until statutory invoice and physical-device sign-offs are complete. Never put guest identities, bank details, passwords, or backup files in GitHub issues, logs or screenshots.

## 1. Protect the current installation before any change

1. Record the installed build and commit on the hotel PC. For a packaged installation, open `installer-build.json` in the program folder (default `%LOCALAPPDATA%\Programs\FortLedger`) and record `version`, `build_number`, and `sha`. For a source checkout, run `git rev-parse HEAD`. If the identity file is absent, record the Windows Installed Apps version and mark the commit unknown.
2. Confirm the matching `.flbk` ledger and `.flba` owner companion are on independently protected storage. Retrieve the passphrase separately and run the rehearsal below. Keep the source machine and its `%LOCALAPPDATA%\FortLedger\data` directory intact. On the installed desktop, use **My Profile → Protected backups → Prepare independent recovery backup** to capture the running ledger; use the source backup command only in a tested checkout.
3. Finish active reservations and restaurant sales. The packaged installation uses the local owner's [Windows update procedure](WINDOWS_UPDATE_NO_REINSTALL_AND_PORT_3000.md). For a source checkout, stop the app using Ctrl+C, confirm no FortLedger instance is serving port 3000, and use `scripts/windows-update.ps1` for its verified pre-update snapshot and update.

## 2. Rehearse the actual encrypted backup without replacing live data

For the installed desktop package, the technician can use the bundled runtime directly. On a replacement PC, first install the approved package without launching it or creating an owner account (see section 3). Fetch the matching `.flbk` and `.flba` from independent storage and supply the separately retained passphrase when prompted. For an existing source checkout with tested dependencies, use its Node 22 executable instead; the existing `windows-recovery-rehearsal.ps1` wrapper is checkout-only.

```powershell
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\FortLedger')
$backup = 'E:\FortLedgerBackups\fortledger-example.flbk'
$backupSecret = Read-Host 'Backup passphrase' -AsSecureString
try {
  $env:FORTLEDGER_BACKUP_PASSPHRASE = [Net.NetworkCredential]::new('', $backupSecret).Password
  & .\node.exe .\src\encrypted-recovery-drill.js $backup --replacement-device
  if ($LASTEXITCODE -ne 0) { throw 'Encrypted pair rehearsal failed. Stop.' }
} finally {
  Remove-Item Env:\FORTLEDGER_BACKUP_PASSPHRASE -ErrorAction SilentlyContinue
  $backupSecret.Dispose()
}
```

Replace the example file with the **actual absolute backup path**. The helper restores the candidate into disposable private storage, checks all table rows, and authenticates the matching owner companion. A missing or tampered companion fails the replacement-device check. On the original packaged host, set `$env:FORTLEDGER_DATA_DIR = Join-Path $env:LOCALAPPDATA 'FortLedger\data'` in this private session and replace `--replacement-device` with `--require-owner-companion` to match the recovered owner credential to the current original account. The original database must remain untouched. This rehearsal cleans up its scratch files and leaves both the hotel installation and backup pair untouched. A successful rehearsal checks the encrypted artifacts. Verify the original owner login during the physical restore below.

**Required human evidence:** date, device, source storage description, backup filename (not guest data or secret), approximate age, recovered seven-room count, and whether synthetic invoices/restaurant records are present. Never record the passphrase.

## 3. Real replacement-Windows restoration — technician-led, physical only

For the desktop package, use its bundled Node runtime and existing recovery helpers; do not install Git, npm or a second Node runtime. If the original installation is a legacy source checkout, the same Node helpers can be run from that checkout with its tested dependencies, but **do not run fresh owner setup** first. This procedure is only for a different Windows machine with a new private Windows user profile. It is not an in-place restore or a staff self-service repair.

1. Preserve the source machine untouched. Copy the authenticated matching `.flbk` and `.flba` pair from independently protected storage to a private local verification folder. Keep the originals and obtain the separately retained passphrase. A new paired backup does not need a separate unencrypted owner hash file. Legacy database-only backups are incomplete and must be reviewed separately.
2. On the replacement PC, install the exact approved Windows desktop package. **Leave both “Open FortLedger in my browser when I sign in to Windows” and the final “Open FortLedger” checkbox unchecked.** Do not open the shortcut or create an owner password. If FortLedger has already run, stop and have the technician review the existing data; never clear it or run these commands against it.
3. With the application stopped, use the following PowerShell 5.1 procedure from that replacement Windows account. The bundled runtime handles the encrypted rehearsal, then decrypts both artifacts into a unique sibling staging directory. Only a successful pair is moved into the new persistent data location; an existing data path or unexpected failure must stop recovery. Keep the technician present; do not open FortLedger or run setup during these steps.

```powershell
$ErrorActionPreference = 'Stop'
$program = Join-Path $env:LOCALAPPDATA 'Programs\FortLedger'
$profile = Join-Path $env:LOCALAPPDATA 'FortLedger'
$data = Join-Path $profile 'data'
$backup = 'E:\FortLedgerBackups\fortledger-example.flbk' # actual absolute path
if (Test-Path -LiteralPath $profile) {
  throw 'Existing FortLedger profile. Stop; do not overwrite or delete any files.'
}
if (-not (Test-Path -LiteralPath (Join-Path $program 'node.exe') -PathType Leaf)) {
  throw 'Approved bundled runtime missing.'
}
if (@(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue).Count) {
  throw 'Port 3000 is in use. Stop; have the technician inspect the running application.'
}
Set-Location -LiteralPath $program
$backupSecret = Read-Host 'Backup passphrase' -AsSecureString
try {
  $env:FORTLEDGER_BACKUP_PASSPHRASE = [Net.NetworkCredential]::new('', $backupSecret).Password
  & .\node.exe .\src\encrypted-recovery-drill.js $backup --replacement-device
  if ($LASTEXITCODE -ne 0) { throw 'Encrypted pair rehearsal failed. Stop.' }
  New-Item -ItemType Directory -Path $profile | Out-Null
  $stage = Join-Path $profile ('recovery-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $stage | Out-Null
  & .\node.exe --input-type=module -e "import path from 'node:path'; import {decryptBackupFile,decryptEncryptedCredentialCompanion} from './src/encrypted-backups.js'; const [backup,stage]=process.argv.slice(1); const secret=process.env.FORTLEDGER_BACKUP_PASSPHRASE; decryptBackupFile(backup,path.join(stage,'fortledger.sqlite'),secret); if(!decryptEncryptedCredentialCompanion(backup,path.join(stage,'admin-auth.json'),secret)) throw new Error('Owner companion missing');" $backup $stage
  if ($LASTEXITCODE -ne 0) { throw 'Pair decryption failed. Stop and protect the staging directory.' }
  [IO.Directory]::Move($stage, $data)
  Write-Host 'Restored encrypted pair to the new profile. Original login still needs verification.'
} finally {
  Remove-Item Env:\FORTLEDGER_BACKUP_PASSPHRASE -ErrorAction SilentlyContinue
  $backupSecret.Dispose()
}
```

The secret is read with a masked prompt, passed to the bundled runtime through the temporary process environment and cleared afterward; it is not part of the command arguments, command history or console output. The recovered database and owner hash are now **unencrypted live application data** inside the new private Windows user profile; SQLite validation may also create its own WAL/SHM sidecars. Move the complete staged directory together and never manually remove those files. Protect it with Windows permissions and disk encryption. If anything fails, leave the original encrypted files unchanged; any partial staging data is private and must be inspected securely by the technician. Do not rerun by deleting an existing profile or moving a partial pair into place.

4. Open the new FortLedger desktop shortcut. Expect the normal login, **not** new owner setup. Have the owner enter the original password privately (the password at the time of the chosen backup). Check the seven physical rooms, known booking/invoice numbers, historic restaurant and payment totals and staff permissions against the recorded backup date; do not create new real hotel records on both computers.
5. Configure independent backup storage through **FortLedger tray → Configure encrypted backups (owner)** using the separately retained passphrase and the replacement PC's approved protected storage. Restart safely and then use **My Profile → Protected backups → Verify latest backup**. The original PC's CurrentUser-DPAPI settings do not transfer to the replacement account.
6. Record actual restore time, account login result, device/operator and discrepancy check privately. If anything differs, stop. Never reset the original owner password, replace the source machine's database or continue live transactions on two ledgers.

An automated scratch rehearsal cannot prove this real replacement-device step. The physical gate remains pending until this procedure is completed and witnessed.

## 4. Epson TM-T82 receipt-paper acceptance — physical only

Use a saved **synthetic** restaurant bill and the real Epson printer on the permitted private LAN.

- Verify actual model, paper width, LAN IP, port and printer readiness with the technician; record device model only, not passwords.
- From the restaurant UI, choose the saved bill's LAN print action. Inspect **the actual paper**: receipt number, quantity, tax wording, line amounts and total. The network state `sent_unverified` only means bytes were sent.
- Repeat with printer off/disconnected. The attempt must be reported uncertain; no duplicate sale or payment may appear.
- Inspect the printer before an explicit reprint. The existing code never retries an uncertain print automatically. A stale `sending` state may be retried only after ten minutes and explicit staff confirmation.
- Test staff role permissions and reprint acknowledgment; confirm no unexpected second paper slip.
- Failure means the Epson release gate remains pending. Browser print is a separate fallback, not proof that LAN printing works.

## 5. Reception and accessibility acceptance — physical devices

On real Windows front-desk computer, tablet/mobile and keyboard-only navigation, verify: new booking; seven-room allocation; actual guest check-in; restaurant room charge; folio collection; checkout; cleaning status; the next arrival; cancellation and refund obligations; 200% browser zoom; focus order and readable controls. Capture **only synthetic** screenshots and keep any device-level accessibility failures in a private checklist. Staff must confirm physical occupancy and real money received.

## 6. GST final-invoice sign-off — accountant required

Final tax invoice issuance remains **disabled**. Present `docs/COMPLIANCE_REVIEW.md`, `src/tax-draft.js`, proforma sample and proposed legal series to the hotel's authorized accountant. Obtain written decisions about applicable accommodation/restaurant tax rules, SAC, place of supply, supplier/recipient data, numbering, invoice/credit-note lifecycle and signature/e-invoice requirements. Do not interpret proforma or restaurant receipt as a lawful statutory tax invoice. Do not enable issuance from CI alone.

## 7. Go/no-go and recovery decision

On the installed desktop, use **My Profile → Release readiness → Review release readiness** and **My Profile → Protected backups → Verify latest backup** as the local owner. If startup fails, use **FortLedger tray → Copy startup diagnostic**, or the startup-error dialog. Only in a tested source checkout use `npm.cmd run release:check -- --json`; it intentionally returns nonzero and `NOT RELEASED` until independent approval mechanisms exist. These are machine diagnostics, never physical certification.

Record one manual private acceptance sheet containing **date, tested device, operator, pass/fail, evidence reference and corrective action** for each gate: Windows replacement restore, Epson paper output, GST accountant sign-off, real-device staff UX and independent encrypted-backup storage. The hotel owner keeps this sheet offline/private. **Any missing or failed gate means NO-GO.**

### If an update is faulty (safe rollback decision)

- Stop the app and do not create new transactions. For a packaged update, preserve the installed build identity, original paired backups and any source-update rollback staging directory/journal. The pre-update SHA and verified backup directory printed by `scripts/windows-update.ps1` apply only to a source checkout.
- **Do not blindly git-reset or downgrade a migrated live database.** A new schema may be incompatible with older code; first decide with the technician whether rolling forward with a fix is safer.
- For a reviewed offline rollback, preserve a copy of the *current* database and credential file, validate the pre-update snapshot and ensure any post-backup bookings/payments are reconciled before deciding to restore. An old snapshot necessarily omits activity after it was taken.
- A technician may use the reviewed restore helper only on an agreed stopped target after preserving current files and reconciling post-backup records. In a tested source checkout its command is `npm.cmd run restore -- <validated-snapshot> <target-database> --confirm`; keep the automatically made `before-restore` safety copy. For replacement Windows use the bundled-runtime procedure in sections 2–3. Restore credentials only from the matching verified backup and verify login; do not erase newer records by trial and error.
- If recovery cannot be demonstrated, remain offline and use a separately approved manual process; do not claim the software is production-ready.

**Release status stays:** `NOT RELEASED` until actual external-device evidence and accountant approval have been completed.

## Live build sync and read-only hotel verification

For source checkouts only, after approving GitHub `main`, use the two-stage [Windows live sync and test guide](LIVE_SYNC_ACCEPTANCE.md): the existing stopped-app `windows-update.ps1` creates a verified pre-update backup and fast-forwards the code, then `windows-live-check.ps1` checks the running local service and diagnostics without changing guest records. Installed desktop packages use the [owner Windows update procedure](WINDOWS_UPDATE_NO_REINSTALL_AND_PORT_3000.md) instead. A pass is not production certification.
