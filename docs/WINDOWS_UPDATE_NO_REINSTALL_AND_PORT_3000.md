# Windows updates — installer loop and orphaned port 3000 recovery

**Issue:** The hotel owner clicks **Update** and only sees **Download verified installer**. Running the newer setup says FortLedger is already running, even after ending `FortLedger.exe` in Task Manager.

## What the installed app actually supports

The installer-managed Windows app and local developer Git checkout have **different** update paths. A successful push/PR does not update an installed copy. A V7-or-newer Windows tray supervisor can apply **verified src/public source-only patches** without replacing `FortLedger.exe` or downloading a new installer, but **only** if all checks pass: exact current GitHub main Linux/Windows/Chromium CI, installed SHA ancestry, matching Git trees and blob hashes, a compatible supervisor, and a verified encrypted SQLite plus original owner-credential checkpoint. Since PR #179 the source channel does not require a Windows installer artifact. Since PR #180 eligible routine source/UI changes may use the existing trusted DPAPI-sealed local checkpoint; independent recovery remains required for protected schema/storage/recovery source patches and disaster-recovery acceptance. The new full installer instead creates and verifies a fresh same-PC checkpoint automatically. Do not substitute a full installer solely to bypass the separate-drive recovery requirement for a protected migration; verify independent paired recovery before deployment.

**My Profile → Application updates → Check for updates** now prioritizes **Apply code update & restart** when eligible and hides the installer download in that case. If the in-place update is blocked (old tray V6 or earlier, native runtime/launcher/package change, missing independent protected backup, no valid build identity, unsupported platform, etc.), the app explains why and explains whether a native upgrade may need a verified installer. The source-only status response does not itself include an installer artifact URL; only an independently verified installer candidate may expose a download. This UI does not relax any cryptographic, access or backup checks.

## Solve the "running in background" installer block

1. **Finish all guest bookings, bills, payments and printer jobs.** A separate-drive backup is recommended for disaster recovery; the new installer automatically verifies a fresh local ledger and credential pair.
2. While FortLedger is still running, use the Windows notification area/system tray icon **FortLedger → Close FortLedger safely**, and allow ongoing requests to finish. Closing the browser tab alone does not close the server.
3. Task Manager ending the `FortLedger.exe` tray parent **can leave the separate `node.exe` listener** running on TCP port 3000. The installer is right to refuse updating program files while the server may be operating. **Do not kill arbitrary `node.exe` processes**—other apps may use Node, and FortLedger may be writing financial data.
4. If the tray was already forcibly ended, **restart Windows normally**, **do not reopen FortLedger**, then try the trusted installer again. This clears an orphaned session without manually hunting and terminating financial operations.
5. If it still fails after restart, check what owns port 3000 **read-only** using PowerShell:

   ```powershell
   Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
     Select-Object LocalAddress, LocalPort, OwningProcess
   ```

   For an actual returned process ID `<PID>`, use:

   ```powershell
   Get-Process -Id <PID> | Select-Object Id, ProcessName, Path
   ```

   If the listener is not FortLedger, do **not** kill it. Have a technician inspect the conflict. You may share only the process name, PID and port result in a support discussion; **never** share a real hotel backup, guest record, credential or private key.
6. The updated installer guard now reports the listener PID/process name in its own error log, and the setup dialog tells the owner how to close the tray/restart safely. It **still refuses installation** until TCP 3000 is free *and* its own fresh paired checkpoint passes. An installer guard error can also indicate missing backup—not just a running app.

## No reinstall vs one-time bootstrap

- **Current V7 tray + eligible code-only release:** owner uses **Apply code update & restart**, no installer download. All hotel records remain in `%LOCALAPPDATA%\FortLedger\data`, separate from installed app files. The updater drains active requests, verifies a new paired checkpoint, closes SQLite, stages/validates changed source and rechecks recovery. If the displayed update SHA and readiness SHA differ, check again before applying.
- **V6-or-earlier tray:** the old native launcher has **no code-patch supervisor**. A new button in GitHub cannot create that native capability on your already-running PC. One verified, guarded **V7 installer upgrade** is required. This is an *upgrade over existing program files*, **not a data reset**.
- **Native/launcher/dependency change after V7:** the owner may again need one verified full installer. Code-only patches cannot replace native binaries.
- **Failed backups/unknown older installer:** never bypass the guard by deleting `fortledger.sqlite` or `admin-auth.json`, moving the data folder, running `taskkill`, forcing Git resets, or disabling the check. Use a verified installer with automatic checkpoint support; if it still reports missing/corrupt original data or an unreadable key, stop for recovery.

**What is NOT verified:** This work and CI do not diagnose your actual Windows process tree or run an update on your workstation. No hotel data was modified. Physical restore, network printer, staff phone and GST approval gates [#135](https://github.com/tchouhanjsm/fortledger/issues/135) and [#147](https://github.com/tchouhanjsm/fortledger/issues/147) remain open.


## Missing protected backup configuration — installer recovery path
This message identifies the legacy installer gate, not an app-running problem. Creating a folder on C: does not satisfy the old separate-drive policy. The new compatible installer automatically creates and authenticates a fresh paired local backup using its bundled runtime before replacing files, even if the old program is absent. There is no external-drive setup or manual verify button prerequisite. A missing/corrupt database or owner credential, redirected folder, unreadable existing backup key, active process or failed checkpoint remains a real blocker. Preserve all data and keys. Local protection is not disaster recovery.

## Interrupted source updates (new compatible launcher)
Before changing any application file, the updater persists the original program files, original build identity and reviewed change plan in the local code-update staging directory. It writes an exclusive interruption marker before the first replacement. The marker is removed only after the new files and build identity are verified, or after a verified rollback. If the machine loses power or the updater crashes, the launcher refuses to start mixed source files; it does not start a fresh ledger or run repeated setup checks. Preserve the staging bundle and existing database and ask owner/IT for reviewed program-file recovery. Do not delete the marker as a workaround. Physical power-loss recovery has not been certified by CI. The launcher change requires a one-time compatible guarded installer upgrade; routine subsequent compatible code updates do not.
