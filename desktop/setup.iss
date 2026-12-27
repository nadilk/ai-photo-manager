#define Product "AI Photo Manager"
#define Exe "AI Photo Manager.exe"

[Setup]
AppId={{245961FB-2482-4599-A23D-A705B55F2425}
AppName={#Product}
AppVersion={#ProductVersion}
AppVerName={#Product}
DefaultDirName={localappdata}\Programs\{#Product}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
DisableDirPage=yes
SetupIconFile=..\.build\app.ico
UninstallDisplayName={#Product}
UninstallDisplayIcon={app}\{#Exe}
OutputBaseFilename=AI-Photo-Manager-Setup
OutputDir=..\release
Compression=zip/1
SolidCompression=yes
CloseApplications=no
RestartApplications=no
WizardStyle=modern
ChangesAssociations=no

[Languages]
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "video"; Description: "{cm:VideoTools}"; Check: NeedsVideo

[Files]
Source: "..\.build\Recycle.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\.build\{#Exe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\.build\node.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\.build\deps\node_modules\*"; DestDir: "{app}\node_modules"; Excludes: "onnxruntime-node\bin\napi-v6\linux\*,onnxruntime-node\bin\napi-v6\darwin\*,onnxruntime-node\bin\napi-v6\win32\arm64\*,.bin\*"; Flags: ignoreversion recursesubdirs
Source: "..\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\server\*.js"; DestDir: "{app}\server"; Flags: ignoreversion
Source: "..\shared\*.js"; DestDir: "{app}\shared"; Flags: ignoreversion
Source: "..\dist\*"; DestDir: "{app}\dist"; Flags: ignoreversion recursesubdirs
Source: "..\scripts\setup-video.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\THIRD_PARTY.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "licenses\*.txt"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\.build\node-license.txt"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\.build\npm-notices.txt"; DestDir: "{app}\licenses"; Flags: ignoreversion
Source: "..\data\tools\clip.onnx"; DestDir: "{app}\resources\tools"; Flags: ignoreversion
Source: "..\data\tools\sface.onnx"; DestDir: "{app}\resources\tools"; Flags: ignoreversion
Source: "..\data\tools\yunet.onnx"; DestDir: "{app}\resources\tools"; Flags: ignoreversion
Source: "..\data\tools\face_landmarks.onnx"; DestDir: "{app}\resources\tools"; Flags: ignoreversion
Source: "face-mesh-LICENSE.txt"; DestDir: "{app}\resources\tools"; Flags: ignoreversion
Source: "..\data\geography\cities1000.zip"; DestDir: "{app}\resources\geography"; Flags: ignoreversion
Source: "..\data\geography\countries.geojson"; DestDir: "{app}\resources\geography"; Flags: ignoreversion
Source: "..\data\geography\ATTRIBUTION.txt"; DestDir: "{app}\resources\geography"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\{#Product}"; Filename: "{app}\{#Exe}"; WorkingDir: "{app}"

[Registry]
Root: HKCU; Subkey: "Software\{#Product}"; ValueType: string; ValueName: "DataDir"; ValueData: "{code:LibraryDir}"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "{#Product}"; ValueData: """{app}\{#Exe}"" --background"; Flags: uninsdeletevalue; Check: ShouldStartAtLogin

[Run]
Filename: "{app}\{#Exe}"; Parameters: "--background"; WorkingDir: "{app}"; Flags: skipifnotsilent nowait; Check: ResumeTray
Filename: "{app}\{#Exe}"; Parameters: "--setup-ai"; WorkingDir: "{app}"; StatusMsg: "{cm:CheckingAI}"; Flags: skipifsilent waituntilterminated
Filename: "{app}\{#Exe}"; Flags: postinstall nowait skipifsilent

[CustomMessages]
ru.VideoTools=Скачать FFmpeg с GitHub для работы с видео
en.VideoTools=Download FFmpeg from GitHub for video support
ru.VideoFailed=Не удалось установить FFmpeg. Для работы с видео повторите установку, когда появится доступ к GitHub.
en.VideoFailed=Could not install FFmpeg. Run setup again when GitHub is available to enable video.
ru.CheckingAI=Настройка локальной модели…
en.CheckingAI=Setting up the local model…

[Code]
var
  StartAtLogin: Boolean;
  WasRunning: Boolean;

function NeedsVideo: Boolean;
begin
  Result := not WizardSilent and not FileExists(ExpandConstant('{app}\resources\tools\ffmpeg.exe'));
end;

procedure CurStepChanged(Step: TSetupStep);
var
  Code: Integer;
begin
  if (Step = ssPostInstall) and not WizardSilent and WizardIsTaskSelected('video') then
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      ExpandConstant('-NoProfile -ExecutionPolicy Bypass -File "{app}\setup-video.ps1" -Destination "{app}\resources\tools"'),
      '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      MsgBox(CustomMessage('VideoFailed'), mbInformation, MB_OK);
end;

function InitializeSetup: Boolean;
begin
  StartAtLogin := (not RegValueExists(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{245961FB-2482-4599-A23D-A705B55F2425}_is1', 'DisplayName'))
    or RegValueExists(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', '{#Product}');
  Result := True;
end;

function LibraryDir(Param: String): String;
begin
  Result := ExpandConstant('{param:LibraryDir|}');
  if Trim(Result) = '' then
    RegQueryStringValue(HKCU, 'Software\{#Product}', 'DataDir', Result);
  if Trim(Result) = '' then
    Result := ExpandConstant('{app}\data');
end;

function ShouldStartAtLogin: Boolean;
begin
  Result := StartAtLogin;
end;

function ResumeTray: Boolean;
begin
  Result := WasRunning;
end;

function StopApp: Boolean;
var
  Code: Integer;
  FileName: String;
begin
  FileName := ExpandConstant('{app}\{#Exe}');
  Result := True;
  if FileExists(FileName) then
    Result := Exec(FileName, '--exit', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  WasRunning := WasRunning or CheckForMutexes('Local\AIPhotoManager-4318-Instance');
  if not StopApp then Result := 'Close AI Photo Manager and retry.';
end;

function InitializeUninstall: Boolean;
begin
  Result := StopApp;
end;
