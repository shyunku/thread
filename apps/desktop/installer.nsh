!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The helper for AI apps and its folder (#117) go when the user uninstalls Thread, not on an update: the
; settings of the AI apps name that file. An installer runs the old uninstaller too, always with
; --updated (app-builder-lib templates/nsis/include/installUtil.nsh), which ${isUpdated} tells.
; What AI apps still run in there is ended first, because a running program cannot be deleted.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${if} ${FileExists} "$LOCALAPPDATA\Thread\agent\*.*"
      Push $0
      nsExec::Exec /TIMEOUT=20000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process | ? { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$env:LOCALAPPDATA + '\Thread\agent\', 'OrdinalIgnoreCase') } | % { Stop-Process -Id $$_.ProcessId -Force }"`
      Pop $0
      RMDir /r "$LOCALAPPDATA\Thread\agent"
      ${if} ${FileExists} "$LOCALAPPDATA\Thread\agent\*.*"
        Sleep 1000
        RMDir /r "$LOCALAPPDATA\Thread\agent"
      ${endIf}
      Pop $0
    ${endIf}
    ; Only when nothing else is in it.
    RMDir "$LOCALAPPDATA\Thread"
  ${endIf}
!macroend

;SilentInstall silent

;Function .onInstSuccess
;  SetOutPath $INSTDIR
;  Exec "$INSTDIR\Thread.exe"
;FunctionEnd