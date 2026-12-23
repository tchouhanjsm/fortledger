; FortLedger per-user installer. No Git/Node/PowerShell commands for staff.
; Build inputs are staged by scripts/build-windows-installer.ps1 on Windows CI.
#ifndef AppVersion
  #define AppVersion "0.1.0.1"
#endif

[Setup]
AppId={{F75885D2-D5D8-40F2-A9F6-A5B988A43E6C}
AppName=FortLedger
AppVersion={#AppVersion}
AppVerName=FortLedger {#AppVersion} (Alpha)
AppPublisher=Garh Jaisal
AppPublisherURL=https://github.com/tchouhanjsm/fortledger
DefaultDirName={localappdata}\Programs\FortLedger
DefaultGroupName=FortLedger
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputDir=..\dist\installer
OutputBaseFilename=FortLedger-Setup-{#AppVersion}-win-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
DisableDirPage=yes
SetupIconFile=..\dist\windows\app\fortledger.ico
UninstallDisplayIcon={app}\FortLedger.exe
AppMutex=Local\FortLedgerDesktopTray
CloseApplications=no
RestartApplications=no
ChangesAssociations=no
DisableWelcomePage=no
AllowNoIcons=no
CreateUninstallRegKey=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Extract only the trusted incoming runtime and self-contained checkpoint helper.
; Keep these early in the solid archive; node.exe is also the installed runtime.
Source: "..\scripts\windows-installer-guard.ps1"; Flags: dontcopy
Source: "..\scripts\windows-installer-checkpoint.mjs"; Flags: dontcopy
Source: "..\dist\windows\app\node.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\windows\app\*"; DestDir: "{app}"; Excludes: "node.exe"; Flags: ignoreversion recursesubdirs createallsubdirs

[Tasks]
Name: "startatlogin"; Description: "Open FortLedger in my browser when I sign in to Windows"; Flags: unchecked

[InstallDelete]
Type: files; Name: "{userstartup}\FortLedger - Open local desk.lnk"; Tasks: not startatlogin

[Icons]
Name: "{userstartup}\FortLedger - Open local desk"; Filename: "{app}\FortLedger.exe"; WorkingDir: "{app}"; Tasks: startatlogin
Name: "{autoprograms}\FortLedger"; Filename: "{app}\FortLedger.exe"; WorkingDir: "{app}"; Comment: "Open the local hotel application"
Name: "{autodesktop}\FortLedger"; Filename: "{app}\FortLedger.exe"; WorkingDir: "{app}"; Comment: "Start FortLedger and open the hotel login"

[Run]
Filename: "{app}\FortLedger.exe"; Description: "Open FortLedger"; Flags: nowait postinstall skipifsilent

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Parameters: String;
  DiagnosticPath: String;
  Diagnostic: AnsiString;
begin
  Result := '';
  ExtractTemporaryFile('windows-installer-guard.ps1');
  ExtractTemporaryFile('windows-installer-checkpoint.mjs');
  ExtractTemporaryFile('node.exe');
  DiagnosticPath := ExpandConstant('{tmp}\fortledger-installer-blocker.txt');
  DeleteFile(DiagnosticPath); { Clear only this installer attempt's temporary error report. }
  Parameters := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{tmp}\windows-installer-guard.ps1') + '" -InstallDirectory "' +
    ExpandConstant('{app}') + '" -Checkpoint "' +
    ExpandConstant('{tmp}\windows-installer-checkpoint.mjs') + '" -Runtime "' +
    ExpandConstant('{tmp}\node.exe') + '" -DiagnosticFile "' +
    DiagnosticPath + '"';
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
              Parameters, '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
  begin
    if LoadStringFromFile(DiagnosticPath, Diagnostic) and (Length(Diagnostic) > 0) then
      Result := String(Diagnostic)
    else
      Result := 'Installation stopped before replacing program files. Close FortLedger safely from the tray. ' +
        'If the tray was ended, restart Windows normally and run this installer before reopening FortLedger. ' +
        'If the error persists, check disk space and the original Windows account. Do not delete hotel records or backup keys.';
    Log(Result);
  end;
end;
