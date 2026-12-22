; IndieTerm Windows 설치 프로그램 (NSIS)
; 사용법: makensis -DVERSION=1.0.0 -DSRC=..\dist\win-unpacked -DOUT=..\dist\IndieTerm-Setup-1.0.0.exe installer.nsi
Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!ifndef SRC
  !define SRC "..\dist\win-unpacked"
!endif
!ifndef OUT
  !define OUT "..\dist\IndieTerm-Setup-${VERSION}.exe"
!endif

!define APPNAME "IndieTerm"
!define EXENAME "IndieTerm.exe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\IndieTerm"

Name "${APPNAME} ${VERSION}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "Software\${APPNAME}" "InstallDir"
RequestExecutionLevel user
BrandingText "${APPNAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=1033 "FileDescription" "${APPNAME} Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "${APPNAME}"
VIAddVersionKey /LANG=1042 "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=1042 "FileDescription" "${APPNAME} 설치 프로그램"
VIAddVersionKey /LANG=1042 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1042 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1042 "LegalCopyright" "${APPNAME}"

!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"
!define MUI_ABORTWARNING
; IndieTerm은 관리자 권한으로 실행되므로(UAC) Exec 대신 ShellExecute로 연다.
!define MUI_FINISHPAGE_RUN ""
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchApp
!define MUI_FINISHPAGE_RUN_TEXT "$(TXT_RUN)"
; 설치 시작할 때 언어(한국어/English)를 고르게 하고, 고른 언어를 기억한다.
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "Software\${APPNAME}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "InstallerLanguage"
!define MUI_LANGDLL_ALLLANGUAGES
!define MUI_LANGDLL_WINDOWTITLE "IndieTerm"
!define MUI_LANGDLL_INFO "설치 언어와 IndieTerm 화면 언어를 고르세요.$\r$\nChoose the setup and IndieTerm display language."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_RESERVEFILE_LANGDLL

LangString TXT_RUN ${LANG_KOREAN} "${APPNAME} 실행"
LangString TXT_RUN ${LANG_ENGLISH} "Run ${APPNAME}"
LangString TXT_RUNNING ${LANG_KOREAN} "IndieTerm이 실행 중입니다. 프로그램을 닫은 뒤 확인을 누르세요."
LangString TXT_RUNNING ${LANG_ENGLISH} "IndieTerm is running. Close it and then click OK."
LangString SEC_MAIN ${LANG_KOREAN} "IndieTerm (필수)"
LangString SEC_MAIN ${LANG_ENGLISH} "IndieTerm (required)"
LangString SEC_DESKTOP ${LANG_KOREAN} "바탕화면 바로가기"
LangString SEC_DESKTOP ${LANG_ENGLISH} "Desktop shortcut"
LangString SEC_NPCAP ${LANG_KOREAN} "Npcap 받아서 설치 (패킷 캡처용, npcap.com)"
LangString SEC_NPCAP ${LANG_ENGLISH} "Download and install Npcap (for packet capture, npcap.com)"
LangString LNK_UNINST ${LANG_KOREAN} "${APPNAME} 제거"
LangString LNK_UNINST ${LANG_ENGLISH} "Uninstall ${APPNAME}"
LangString TXT_NPCAP_HAVE ${LANG_KOREAN} "Npcap이 이미 설치되어 있습니다."
LangString TXT_NPCAP_HAVE ${LANG_ENGLISH} "Npcap is already installed."
LangString TXT_NPCAP_GET ${LANG_KOREAN} "npcap.com에서 Npcap을 내려받아 설치 창을 엽니다..."
LangString TXT_NPCAP_GET ${LANG_ENGLISH} "Downloading Npcap from npcap.com and opening its setup window..."
LangString TXT_NPCAP_OK ${LANG_KOREAN} "Npcap 준비 완료"
LangString TXT_NPCAP_OK ${LANG_ENGLISH} "Npcap is ready"
LangString TXT_NPCAP_FAIL ${LANG_KOREAN} "Npcap이 설치되지 않았습니다 (코드 $0). 나중에 IndieTerm의 패킷 캡처 화면에서 설치할 수 있습니다."
LangString TXT_NPCAP_FAIL ${LANG_ENGLISH} "Npcap was not installed (code $0). You can install it later from the IndieTerm packet capture screen."

Function .onInit
  !insertmacro MUI_LANGDLL_DISPLAY
  ; 실행 중이면 IndieTerm.exe를 쓸 수 없다. 자동 업데이트(/S)는 앱이 닫힐 때까지 최대 30초 기다린다.
  ReadRegStr $3 HKCU "Software\${APPNAME}" "InstallDir"
  StrCmp $3 "" 0 +2
    StrCpy $3 "$LOCALAPPDATA\Programs\${APPNAME}"
  StrCpy $4 0
  check_running:
    IfFileExists "$3\${EXENAME}" 0 not_running
    ClearErrors
    FileOpen $0 "$3\${EXENAME}" a
    IfErrors 0 opened
    IfSilent 0 ask_close
      IntOp $4 $4 + 1
      IntCmp $4 60 0 0 give_up
      Sleep 500
      Goto check_running
    give_up:
      Abort
    ask_close:
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(TXT_RUNNING)" IDOK check_running
      Abort
    opened:
    FileClose $0
  not_running:
FunctionEnd

Function .onInstSuccess
  ; 자동 업데이트가 끝나면 IndieTerm을 다시 연다.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/RUN" $1
  IfErrors +2
    ExecShell "open" "$INSTDIR\${EXENAME}"
FunctionEnd

Function LaunchApp
  ExecShell "open" "$INSTDIR\${EXENAME}"
FunctionEnd

Function un.onInit
  !insertmacro MUI_UNGETLANGUAGE
FunctionEnd

Section "$(SEC_MAIN)" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\resources"
  File /r "${SRC}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\${APPNAME}" "InstallDir" "$INSTDIR"
  ; IndieTerm 화면 언어: 설정이 "자동"이면 여기서 고른 언어를 쓴다.
  StrCmp $LANGUAGE ${LANG_ENGLISH} 0 +3
    WriteRegStr HKCU "Software\${APPNAME}" "Language" "en"
    Goto +2
    WriteRegStr HKCU "Software\${APPNAME}" "Language" "ko"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortcut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  Delete "$SMPROGRAMS\${APPNAME}\${APPNAME} 제거.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk"
  CreateShortcut "$SMPROGRAMS\${APPNAME}\$(LNK_UNINST).lnk" "$INSTDIR\Uninstall.exe"
SectionEnd

Section "$(SEC_DESKTOP)" SecDesktop
  ; 자동 업데이트 때는 바탕화면 바로가기를 지웠던 사람에게 다시 만들지 않는다.
  IfSilent 0 +2
    IfFileExists "$DESKTOP\${APPNAME}.lnk" 0 desktop_done
  CreateShortcut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  desktop_done:
SectionEnd

Section "$(SEC_NPCAP)" SecNpcap
  ; 무료 Npcap은 설치 파일에 넣어 재배포할 수 없으므로 npcap.com에서 받아
  ; Npcap 자체 설치 창을 띄운다. 라이선스 동의는 사용자가 그 창에서 직접 한다.
  IfSilent npcap_done
  ${If} ${RunningX64}
    ${DisableX64FSRedirection}
  ${EndIf}
  IfFileExists "$WINDIR\System32\Npcap\wpcap.dll" 0 npcap_need
    ${If} ${RunningX64}
      ${EnableX64FSRedirection}
    ${EndIf}
    DetailPrint "$(TXT_NPCAP_HAVE)"
    Goto npcap_done
  npcap_need:
  ${If} ${RunningX64}
    ${EnableX64FSRedirection}
  ${EndIf}
  StrCpy $1 "powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy $1 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  StrCpy $2 "ko"
  StrCmp $LANGUAGE ${LANG_ENGLISH} 0 +2
    StrCpy $2 "en"
  DetailPrint "$(TXT_NPCAP_GET)"
  ExecWait '"$1" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\npcap-install.ps1" -FromInstaller -Lang $2' $0
  StrCmp $0 "0" 0 +3
    DetailPrint "$(TXT_NPCAP_OK)"
    Goto npcap_done
  DetailPrint "$(TXT_NPCAP_FAIL)"
  npcap_done:
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${APPNAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APPNAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "Software\${APPNAME}"
  ; 저장된 서버 목록과 자격증명(%APPDATA%\IndieTerm)은 남겨 둔다.
  ; Npcap은 다른 프로그램(Wireshark 등)도 쓰므로 지우지 않는다. (Windows 앱 목록에서 따로 제거)
SectionEnd
