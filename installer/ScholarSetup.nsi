Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor zlib
!include MUI2.nsh
!include LogicLib.nsh
!include x64.nsh
!include FileFunc.nsh
!include "setup-build.nsh"

Name "${PRODUCT}"
!ifndef SETUP_FILE
  !define SETUP_FILE "ScholarSetup.exe"
!endif
OutFile "${SETUP_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"
Icon "${APP_ICON}"
UninstallIcon "${APP_ICON}"
ShowInstDetails show
ShowUninstDetails show

Var Upgrading
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpgradePage
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpgradePage
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Scholar.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "此安装包需要 Windows x64。" /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext current
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    ReadRegStr $INSTDIR HKCU "${UNINSTALL_KEY}" "InstallLocation"
    IfFileExists "$INSTDIR\ScholarManagedInstall.json" +3 0
    MessageBox MB_OK|MB_ICONSTOP "找不到可更新的 Scholar 安装目录。" /SD IDOK
    Abort
    StrCpy $Upgrading "-Update"
  ${EndIf}
FunctionEnd

Function SkipUpgradePage
  ${If} $Upgrading != ""
    Abort
  ${EndIf}
FunctionEnd

Section "安装 Scholar"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "install-components.ps1"
  File "components.json"
  !ifdef EMBED_COMPONENTS
    File "${CORE_ARCHIVE}"
    File "${TRANSLATION_ARCHIVE}"
    File "${LAYOUT_ARCHIVE}"
    StrCpy $R9 "$PLUGINSDIR"
  !else
    StrCpy $R9 "$EXEDIR"
  !endif
  DetailPrint "准备程序、本机翻译和高级排版组件…"
  StrCpy $R8 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy $R8 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToLog '"$R8" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-components.ps1" -InstallDirectory "$INSTDIR\." -InstallerDirectory "$R9\." -Manifest "$PLUGINSDIR\components.json" -ErrorLog "$TEMP\ScholarSetup-error.log" $Upgrading'
  Pop $0
  ${If} $0 != 0
    SetErrorLevel 1
    MessageBox MB_OK|MB_ICONSTOP "安装未完成。请查看安装详情或 $TEMP\ScholarSetup-error.log。" /SD IDOK
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Scholar"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Scholar.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" ${INSTALL_KIB}
  IfSilent +2
    CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\Scholar.exe"
  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\Scholar.exe"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  StrCmp $0 $INSTDIR +2 0
    Abort
  IfFileExists "$INSTDIR\ScholarManagedInstall.json" +2 0
    Abort
  Push "$INSTDIR"
  Call un.CheckPlainDirectory
  !include "check-components.nsh"
  SetOutPath "$TEMP"
  ClearErrors
  Delete "$INSTDIR\Scholar.exe"
  IfErrors 0 +3
    MessageBox MB_OK|MB_ICONSTOP "请先关闭 Scholar，再重新运行卸载程序。" /SD IDOK
    Abort
  !include "remove-components.nsh"
  Delete "$INSTDIR\ScholarManagedInstall.json"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  Delete "$DESKTOP\${PRODUCT}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  RMDir "$INSTDIR"
SectionEnd

Function un.CheckPlainDirectory
  Pop $0
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
  ${If} $1 != -1
    IntOp $1 $1 & 0x400
    ${If} $1 != 0
      MessageBox MB_OK|MB_ICONSTOP "安装组件目录被重定向。已停止卸载，文献库保留。" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd
