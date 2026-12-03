!macro customInit
  ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == ""
    StrCpy $INSTDIR "D:\HuiAgent\App"
  ${EndIf}
!macroend

!macro customRemoveFiles
  StrCpy $R9 "0"
  IfFileExists "$INSTDIR\Data\*.*" 0 +2
  StrCpy $R9 "1"
  IfFileExists "$INSTDIR\VM\*.*" 0 +2
  StrCpy $R9 "1"
  IfFileExists "$INSTDIR\Backups\*.*" 0 +2
  StrCpy $R9 "1"
  StrCmp $R9 "0" huiagent_remove_files
  MessageBox MB_ICONSTOP "HuiAgent 检测到安装目录中包含 Data、VM 或 Backups 数据。为防止误删，卸载已停止。请先手动备份并移走这些目录。"
  Abort
  huiagent_remove_files:
  SetOutPath $TEMP
  RMDir /r "$INSTDIR"
!macroend
