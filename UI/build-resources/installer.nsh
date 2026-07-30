!macro customInstallMode
  ; 原安装向导允许在当前用户和所有用户之间选择，因此同一台电脑可能同时留下
  ; HKCU 与 HKLM 两套安装记录，升级和卸载时也必须猜测用户要处理哪一套状态。
  ; 产品现在明确只支持当前用户安装：这里清除机器安装标志并强制当前用户标志，
  ; 让 electron-builder 跳过范围选择页，同时避免安装流程触发管理员提权。
  StrCpy $isForceMachineInstall "0"
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customRemoveFiles
  ; electron-builder 默认使用 RMDir /r 删除安装目录，却不检查删除后是否仍有文件。
  ; 一旦文件被应用进程、安全软件或其他程序占用，后续流程仍可能删除快捷方式和
  ; 注册信息，最终呈现“卸载完成”但保留大量程序文件的错误状态。
  ;
  ; 先把当前工作目录移到临时目录，避免卸载器自身的工作目录妨碍删除；随后检查
  ; 安装目录是否仍包含内容。发现残留时立即显示可操作的中文错误、返回失败码并
  ; 中止本节，确保注册信息不会在程序文件清理失败后被错误地当作成功路径删除。
  SetOutPath "$TEMP"
  ClearErrors
  RMDir /r "$INSTDIR"
  IfFileExists "$INSTDIR\*.*" triggerpad_cleanup_failed triggerpad_cleanup_done

  triggerpad_cleanup_failed:
    MessageBox MB_OK|MB_ICONSTOP "TriggerPad 程序文件未能完全删除。请关闭占用文件的程序后重新运行卸载器。"
    SetErrorLevel 2
    Abort

  triggerpad_cleanup_done:
!macroend
