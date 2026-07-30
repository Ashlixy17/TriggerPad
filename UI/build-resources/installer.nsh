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
  ; 实际占用测试证明，直接删除会先移除卸载器等可删除文件，最后才发现锁定文件；
  ; 此时即使报告失败，用户也失去了重新运行卸载器的入口。
  ;
  ; 这里复用 electron-builder 已提供的原子移动与恢复函数：先把每个程序文件移动
  ; 到卸载器临时目录，任一文件无法移动时立即把此前移动的内容全部还原。只有整棵
  ; 目录均可移动时才进入成功路径，因此失败后安装、卸载器和注册入口仍保持完整。
  SetOutPath "$TEMP"
  CreateDirectory "$PLUGINSDIR\old-install"
  Push ""
  Call un.atomicRMDir
  Pop $R0

  ${if} $R0 != 0
    Push ""
    Call un.restoreFiles
    Pop $R1

    MessageBox MB_OK|MB_ICONSTOP "TriggerPad 程序文件未能完全删除。请关闭占用文件的程序后重新运行卸载器。"
    SetErrorLevel 2
    ; Abort 在卸载 Section 内不会可靠阻止后续快捷方式和注册信息清理。
    ; Quit 会保留上方设置的失败退出码并立即结束进程，避免出现“程序残留但卸载
    ; 入口已删除”的不可恢复状态。
    Quit
  ${endif}

  ; 全部文件已经安全移入 $PLUGINSDIR\old-install；NSIS 退出时会清理该临时目录。
  ; atomicRMDir 只移动文件而保留原有目录层级，因此必须递归移除已经完全空置的
  ; 目录树。此时目录中不再包含程序文件，/r 只处理空目录，不会产生部分删除状态。
  RMDir /r "$INSTDIR"
!macroend
