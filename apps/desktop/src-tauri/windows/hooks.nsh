; Block installation on non-x64 Windows (32-bit systems).
!macro NSIS_HOOK_PREINSTALL
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Chestnut Editor requires 64-bit Windows and cannot be installed on this system." /SD IDOK
    Abort
  ${EndIf}
!macroend

; Fresh install (incl. uninstall + reinstall) shows the onboarding tour once; updates keep the marker.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    SetShellVarContext current
    Delete "$LOCALAPPDATA\${BUNDLEID}\onboarding-done"
  ${EndIf}
!macroend
