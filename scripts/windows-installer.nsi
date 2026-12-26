; Per-user installer for a cross-compiled Windows build. No administrator rights needed.
; makensis -DSRC=<folder with the .exe and WebView2Loader.dll> -DOUT=<installer path> scripts/windows-installer.nsi
Unicode true
!include MUI2.nsh
!include x64.nsh
!define NAME "Personal Life OS"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PersonalLifeOS"
!define WV2 "Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\Personal Life OS"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "0.10.0.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} Setup"
VIAddVersionKey FileVersion "0.10.0"
VIAddVersionKey LegalCopyright ""
!define MUI_ICON "..\src-tauri\app\icons\icon.ico"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${NAME}.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\${WV2}" "pv"
  ReadRegStr $1 HKCU "Software\${WV2}" "pv"
  ${If} "$0$1" == ""
    MessageBox MB_ICONINFORMATION|MB_OK "This computer does not have the Microsoft Edge WebView2 Runtime, which ${NAME} needs to display its window. Install it from Microsoft: https://developer.microsoft.com/microsoft-edge/webview2" /SD IDOK
  ${EndIf}
  SetOutPath "$INSTDIR"
  File "/oname=${NAME}.exe" "${SRC}/personal-life-os.exe"
  File "${SRC}/WebView2Loader.dll"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "0.10.0"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
SectionEnd

; Personal data in %APPDATA%\com.personallifeos.desktop is deliberately kept.
Section "Uninstall"
  Delete "$INSTDIR\${NAME}.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
