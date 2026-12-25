# FortLedger Windows desktop installer — owner and staff guide

### Use FortLedger from the browser

On the host PC, select **Open FortLedger in my browser when I sign in to Windows** during setup for automatic startup. Leave it unchecked for manual launch. Use the same Windows account each day. The tray icon runs the local server. Closing the browser tab leaves it running. Reopen from the tray or bookmark the dashboard at http://127.0.0.1:3000/#dashboard for default local mode. Use the configured HTTPS address for staff LAN mode.

The desktop installer prepares its own local checkpoint for an existing ledger. There is no need to select a backup folder during this step. The separate source installation script now defaults to postponing external drive setup when you press Enter. A folder on C: does not protect against losing C:. Configure independent recovery before live use.


**Status: unsigned alpha / physical Windows acceptance pending.** This is a separate distribution channel from the developer Git checkout. The installer does **not** require Git, Node.js, npm, PowerShell commands or a development terminal on the receptionist's computer.

## Staff workflow

1. The **owner** downloads the trusted `FortLedger-Setup-*.exe` from the repository's successful **Windows Installer (unsigned alpha)** GitHub Actions run. The .exe is a build artifact, not a file to generate on the reception PC. Verify the source and SHA-256 reported in the Actions build log. GitHub Actions artifact downloads may require a GitHub login; the owner can transfer the same verified .exe to the hotel's PC via a trusted channel.
2. Finish hotel operations and close any running FortLedger. Double-click the installer. It installs only app files into this Windows user's `%LOCALAPPDATA%\Programs\FortLedger`, without admin privileges.
3. An icon named **FortLedger** appears in the Desktop and Start Menu. On a new *empty* hotel computer, double-click it. A one-time private owner password dialog is shown. Choose and confirm a 12–256 character owner password; the password is sent via local stdin, never a command-line parameter. An initial seven-room SQLite ledger is created only if BOTH the database and the original owner credential file are absent.
4. The same click opens the browser at **http://127.0.0.1:3000**, with FortLedger's normal login. The staff sign in with their own assigned role accounts. Staff do not see a Node/PowerShell console.
5. Closing the browser does not stop the local app. Use the **FortLedger icon in the Windows notification area/system tray** to open it again; double-clicking the desktop shortcut also reopens the browser. At the end of hotel operations, **FortLedger tray → Close FortLedger safely**, after finishing open bills/bookings. The launcher sends a shutdown request via private stdin and waits for active HTTP requests to finish. It does not force-kill financial transactions.

A menu action **Configure encrypted backups (owner)** opens the existing guarded external-drive setup for the owner. This is initial administrative setup, not an everyday staff task.

### If the first owner setup is interrupted

A fresh package prepares the new seven-room database and verified password hash in a separate private staging directory. It publishes both at once only after validation, so an interrupted setup before publication does not create a database without its owner credential in the live data directory. Reopen FortLedger and complete the owner password dialog again only if the authoritative data directory is still absent or empty. An abandoned setup staging directory next to the data directory is not the live ledger; leave it intact for owner/IT review.

If the live directory contains an existing database, password file, SQLite WAL or unknown files, setup refuses to replace it, even if an older interrupted installer produced the incomplete pair. Never delete the directory or create a replacement password. Recover the original complete, verified database and credential pair with owner/IT before resuming. No automatic repair of a historical incomplete pair is attempted.
### When the desktop app cannot start

Use **FortLedger tray → Copy startup diagnostic**, or choose **Yes** in the startup-error dialog to copy its short support report. It lists the installed build identifier, last startup stage and backup settings state without including private file paths, raw process messages, passwords, backup secrets or guest records. It runs in the bundled launcher while the server is unavailable; Git, npm and the web UI are not required. The report is a diagnostic, not an automatic repair or a recovery certificate. Share it only with the owner/IT. Never reset the hotel data or owner password to resolve a startup problem.

The desktop shortcut, tray open action and startup health probe always use **http://127.0.0.1:3000/** on the host computer, including when staff LAN mode is configured. The separate **Staff phones** URL remains the configured private HTTPS endpoint; phone certificates and firewall restrictions are unchanged. Health checks report only that the authenticated login endpoint responded during startup, not that an original-owner login or backup restore was performed.

## Where hotel data lives

- **Code and bundled Node runtime:** `%LOCALAPPDATA%\Programs\FortLedger`. These are replaceable program files.
- **Hotel ledger and owner credential:** `%LOCALAPPDATA%\FortLedger\data\fortledger.sqlite` and `admin-auth.json`. These are **never packaged into the installer** and are **not deleted on uninstall**.
- **Protected backup configuration:** `%LOCALAPPDATA%\FortLedger\backup-settings.json` (Windows CurrentUser-DPAPI protected). Encrypted `.flbk` backups stay on a separate protected drive/share configured by the owner. The passphrase also needs a separate offline record for new-PC recovery.

For an **existing Mac hotel**, migrate the consistent SQLite snapshot **and** original `admin-auth.json` with the reviewed [handover procedure](WINDOWS_HANDOVER_IMPORT.md), **before launching the new Windows app**. Never start with a blank hotel ledger if real bookings already exist on the Mac. The current handover tool itself requires a technical owner once; that is different from the staff's ongoing one-icon workflow. Do not dual-write the Mac and Windows copies.

## Installing a newer version

The **installer-managed** build does not have a Git checkout. On a compatible installed supervisor, **My Profile → Application updates → Check for updates** prioritizes **Apply code update & restart** for eligible source-only changes verified against exact-main Linux/Windows/Chromium CI. Routine changes may use verified same-PC checkpoints; protected schema/storage/recovery changes require independent encrypted ledger and matching original-owner recovery. **Download verified installer** is the official unexpired installer artifact for an exact approved candidate when a native/bootstrap change or other supported installer requirement prevents a code-only patch. It opens the artifact download, not an executable or command runner, and never silently restarts active hotel operations. See the [Windows updates guide](WINDOWS_UPDATE_NO_REINSTALL_AND_PORT_3000.md). The developer's Git supervisor belongs to a separate Git-based installation. Older installed builds without an embedded build number must be reviewed as an unknown version.

When a full installer is genuinely required:

1. Finish all reservations, restaurant bills and payments, and close the tray application safely.
2. Run the newer verified FortLedger setup. The installer creates and verifies a fresh AES-GCM encrypted ledger and owner credential pair automatically under the original Windows profile before replacing program files. The installer does not require external backup setup for its automatic same-PC checkpoint. That checkpoint is not independent disaster recovery; complete independent paired recovery before any protected migration and before physical release acceptance.
3. Setup refuses a live port-3000 listener, an incomplete or invalid database/password pair, an unreadable existing local backup key or a failed checkpoint. It uses the incoming bundled runtime, so previously uninstalled program files are not required.
4. After installation, open the FortLedger shortcut. The original database and owner password are reused. Verify seven rooms, prior bookings, invoice numbers, food bills and stored payments; if any mismatch occurs, stop making new financial records and investigate the backup.

**Uninstall does not remove guest records or backups**, by design. Do not assume reinstalling deletes hotel records; never intentionally delete the persistent data folder as a repair step.

## Build and trust limitations

The builder runs on GitHub's Windows runner, bundles exactly the installed Node 22 executable, production-only npm dependencies including native Windows SQLite, public assets and app source, and compiles a small .NET Framework 4 Windows Forms launcher. It runs packaged first-run, login and graceful-exit smoke tests before Inno Setup creates a per-user Windows x64 installer. The GitHub workflow retains the `.exe` artifact for 30 days.

**No code-signing certificate is configured.** Windows SmartScreen may flag the unsigned executable. Staff should not bypass unexpected security warnings or download installers from untrusted senders: the owner must verify the release source and SHA-256 and decide deployment. No actual Windows PC, printer, backup drive, staff Wi-Fi or accountant GST review is certified by GitHub CI. This remains **ACTIVE ALPHA — NOT RELEASED**.

## Backup health and update acceptance

Automatic encrypted backups use the separately protected directory selected in **Configure encrypted backups** from the Windows tray. With valid CurrentUser-DPAPI settings available to the installed Windows account, the app makes a snapshot at startup and every 24 hours while the app is running, keeping the latest 30 files; backups do **not** run when the program is closed. Keep the external drive connected. Newer backups are a **paired** encrypted `.flbk` SQLite ledger and `.flba` original owner-credential artifact. Legacy SQLite-only backups do **not** contain the owner credentials and no longer qualify for a protected Windows upgrade. Keep the passphrase offline and rehearse recovery of both files on another computer.

The owner can now open **My Profile → Protected backups → Verify latest backup**. This explicitly decrypts the newest `.flbk` into disposable private storage and checks the seven-room SQLite structure. The result never exposes a private path, passphrase or guest name. A successful local test is not an off-device restore, and the `independent_drive` result checks drive roots, not encryption/recoverability. Rehearse a full [replacement-device restore with the bundled runtime](PHASE8_OPERATOR_HANDOVER.md#3-real-replacement-windows-restoration--technician-led-physical-only) before permitting a live hotel upgrade. A technician must do this on a different, fresh Windows profile without launching initial owner setup.

The **Download verified installer** action appears only when the official artifact and exact-main-commit checks succeed, and only for an authenticated owner on the local PC. After downloading, finish forms, safely stop the tray application, verify backups and run the new `.exe` with the existing installer guard. **A push alone is not a software release**; a fully tested build with a retained artifact is required. The EXE is still unsigned alpha; this installer fallback is a safe notification+download workflow, **not an unattended one-click install**. Compatible source updates use the separate in-app action.

## Optional HTTPS access on hotel staff phones

Owner/IT can configure a private IPv4 listener using **FortLedger tray → Private hotel Wi-Fi HTTPS (owner/IT)**, which requires UAC approval, a certificate with the exact IP SAN, and a staff-subnet firewall allow rule. The phone then accesses `https://<hotel-PC-private-IP>:3000` only when on the staff Wi-Fi, with the issuer explicitly trusted. The Windows tray offers a separate action to return to strictly localhost-only. The original C# and Node app stays local-first and offline-capable. See [private staff-network guide](WINDOWS_STAFF_WIFI.md); do **not** bypass certificate warnings or expose the port to guest Wi-Fi or the internet.

## Automatic same-PC emergency backups without setup

If the Windows owner has **not** yet configured a separately protected backup drive, a newer FortLedger desktop launcher automatically creates encrypted emergency snapshots under `%LOCALAPPDATA%\\FortLedger\\local-backups`, with a stable **CurrentUser-DPAPI-sealed random secret** under `%LOCALAPPDATA%\\FortLedger\\local-backup-settings.json`. The backup status panel labels these as *not disaster-safe*. FortLedger creates one on startup and once per 24 hours while it runs, retaining the newest 30 database backups. After the paired-credential version is installed, new snapshots also carry the encrypted original owner credential companion.

These snapshots are **only recoverable within the original Windows user context** while its DPAPI key is intact. They are on the **same drive as the live ledger**, so ransomware, disk loss, profile corruption or hardware failure may destroy both the data and its only decryption key. They are not independent replacements for the owner's separate encrypted backup drive, separate passphrase record or off-device restore rehearsal. The owner dashboard explicitly continues to show **backup attention** for local-only copies; compatible routine source patches and the new full installer can use verified local protection.

When the owner later completes **FortLedger tray → Configure encrypted backups**, the app loads those external settings on the next startup and uses the owner-managed off-device storage. Existing local emergency snapshots are not overwritten or deleted. If the old local backup files remain but their DPAPI key file is missing/corrupt, startup **refuses to generate a new unrelated key**, rather than silently orphaning the old encrypted files. Keep the original Windows account and encrypted backup folder protected.

## Quiet owner-only release indicator

On the local Windows PC, FortLedger performs a **read-only release check after owner sign-in** and checks again no more than once every six hours while the app remains open. When a newer verified source revision or installer candidate is found, a small **New update** action appears in the workspace header. Clicking it opens **My Profile → Application updates** for a deliberate review. Cashiers, front desk and managers cannot see it or make those update requests; staff phones on private Wi-Fi do not receive update controls.

This indicator does **not** install, restart or migrate anything. The owner reviews update eligibility in the Update Center: compatible verified source changes use **Apply code update & restart**, with independent paired recovery required for protected migrations. If a full installer is required, finish all money/booking operations, close from the tray, then run the exact verified `.exe`; it prepares the fresh same-PC checkpoint automatically. Do not substitute an installer to bypass independent recovery for a protected migration. Merely pushing a PR is not an installable release; a completed tested main build is required.

## Prepare independent recovery backup — one owner action

After connecting and configuring a **separately encrypted/protected drive** through the Windows tray and restarting FortLedger, open **My Profile → Protected backups → Prepare independent recovery backup** on the hotel PC while signed in as owner. FortLedger creates a fresh encrypted pair (`.flbk` for the hotel ledger and `.flba` for the owner credential) on that separate drive, decrypts it into temporary isolated recovery files, verifies the whole SQLite database and owner-credential recovery, and leaves the live bookings and staff accounts unchanged. It cannot write to the same-PC emergency-backup folder, and it does not start or install an update.

Only a local owner can invoke this action, and two overlapping attempts are refused. The tray's graceful shutdown waits for a backup in progress before closing the ledger. If independent backup preparation fails, review external-drive health and stop any protected migration until independent paired recovery succeeds. A passing rehearsal is useful but is **not** proof of physically encrypted off-device storage, drive redundancy, or replacement-PC recovery. Keep the secret independently and rehearse recovery on another PC. For an eligible source-only update, finish staff work and follow the [owner Windows update procedure](WINDOWS_UPDATE_NO_REINSTALL_AND_PORT_3000.md). Only if a full installer is genuinely required, close FortLedger safely and install the exact approved EXE **over the old one**. After either update, verify original accounts, bookings, payments, invoices and bills. Uninstall is unnecessary for normal upgrades. Never reinitialize or delete original data.


## Automatic checkpoint installer — recovery from the old backup loop
The earlier installer required a preconfigured separate drive and a fresh verified backup from the old installation. A local folder alone could not satisfy it. The new installer prepares a fresh authenticated SQLite + owner credential backup using its bundled Node runtime and the original DPAPI-protected local key. It verifies an isolated restored database before copying program files. Existing encrypted backups and keys are preserved. The program directory defaults to the previous installation and must never overlap the persistent data profile. A previously uninstalled app can be reinstalled using the existing ledger and original login, with the same mandatory checkpoint. No additional runtime dependency or external storage is required for this operation.

If independent storage is disconnected, the launcher falls back to same-PC protection and preserves the external settings. If no backup key is usable, normal hotel operation remains available, but protected updates remain blocked. The owner should restore backup protection rather than reset keys or data. Same-PC protection cannot survive loss of the disk or Windows profile; independent recovery remains an explicit release acceptance requirement.

### Candidate startup check · 25 December 2026

Once the installed updater includes this check, each approved source-only patch keeps its rollback files while a fresh bundled Node process checks the browser entry script and starts a disposable seven-room workspace. It verifies the login gate, a synthetic sign-in, the reception page and the room list on a temporary loopback port. The check uses an in-memory database and does not start staff LAN access, printing or backup jobs.

A timeout, syntax error, missing completion signal or failed check invokes the existing verified program-file rollback. If the rollback cannot be verified, keep the host stopped and preserve the recovery folder. Never delete hotel data or recreate credentials to clear a startup failure.

This rehearsal does not cover the real Windows account, original hotel database, occupied production port, LAN certificates or printer. Wait for the real sign-in screen. The tray still reports a failed live start separately. A machine on an older updater must first receive the new code through its existing supported update path.
