; FunSync Player: electron-builder's "is the app running?" check, with ONE change.
;
; electron-builder 26 finds the app's processes with a PowerShell command that has
; the install folder written into it between single quotes:
;   ...$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')...
; A folder with an apostrophe, as under a Windows user name like O'Brien
; (C:\Users\O'Brien\AppData\Local\Programs\FunSync Player), ends the quoted string
; early: PowerShell fails to parse the command, the check answers "not running",
; and the installer goes on to replace files the app or its backend still has open
; (found 2026-12-08 in the Electron 41 -> 45 / builder 25 -> 26 update test;
; builder 25 looked the app up by its .exe name and had no such problem).
;
; Here the folder reaches PowerShell in an environment variable ($env:FUNSYNC_INSTDIR),
; so no character in it can change the command. Everything else is builder 26.18.1's
; own logic (templates/nsis/include/allowOnlyOneInstallerInstance.nsh: _CHECK_APP_RUNNING,
; FIND_PROCESS, KILL_PROCESS), kept line for line so a builder update can be compared.
; Used by the installer AND the uninstaller (the installer runs the old uninstaller).

; electron-builder includes these itself only when customCheckAppRunning is NOT defined.
!include "getProcessInfo.nsh"
Var pid

!macro FUNSYNC_FIND_PROCESS _FILE _RETURN
  ${if} $IsPowerShellAvailable == 0
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if ((Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith($$env:FUNSYNC_INSTDIR, 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }"`
    Pop ${_RETURN}
  ${else}
    !ifdef INSTALL_MODE_PER_ALL_USERS
      nsExec::Exec `"$CmdPath" /C tasklist /FI "IMAGENAME eq ${_FILE}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${_FILE}\""`
      Pop ${_RETURN}
    !else
      nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${_FILE}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${_FILE}\""`
      Pop ${_RETURN}
    !endif
  ${endIf}
!macroend

!macro FUNSYNC_KILL_PROCESS _FILE _FORCE
  Push $0
  ${if} ${_FORCE} == 1
    ${if} $IsPowerShellAvailable == 0
      StrCpy $0 "-Force"
    ${else}
      StrCpy $0 "/F"
    ${endIf}
  ${else}
    StrCpy $0 ""
  ${endIf}

  ${if} $IsPowerShellAvailable == 0
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith($$env:FUNSYNC_INSTDIR, 'CurrentCultureIgnoreCase')} | % { Stop-Process -Id $$_.ProcessId $0 }"`
  ${else}
    !ifdef INSTALL_MODE_PER_ALL_USERS
      nsExec::Exec `taskkill /IM "${_FILE}" /FI "PID ne $pid"`
    !else
      nsExec::Exec `"$CmdPath" /C taskkill $0 /IM "${_FILE}" /FI "PID ne $pid" /FI "USERNAME eq %USERNAME%"`
    !endif
  ${endIf}
  Pop $0
!macroend

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  ; The install folder for the PowerShell commands above (inherited by nsExec's child).
  System::Call 'Kernel32::SetEnvironmentVariable(t "FUNSYNC_INSTDIR", t "$INSTDIR")'

  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  ${if} $3 != "${APP_EXECUTABLE_FILENAME}"
    ${if} ${isUpdated}
      # allow app to exit without explicit kill
      Sleep 300
    ${endIf}

    !insertmacro FUNSYNC_FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 == 0
      ${if} ${isUpdated}
        # allow app to exit without explicit kill
        Sleep 1000
        Goto funsync_doStopProcess
      ${endIf}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK funsync_doStopProcess
      Quit

      funsync_doStopProcess:

      DetailPrint "$(appClosing)"

      !insertmacro FUNSYNC_KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 0
      # to ensure that files are not "in-use"
      Sleep 300

      # Retry counter
      StrCpy $R1 0

      funsync_loop:
        IntOp $R1 $R1 + 1

        !insertmacro FUNSYNC_FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 == 0
          # wait to give a chance to exit gracefully
          Sleep 1000
          !insertmacro FUNSYNC_KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1 # 1 = force kill
          !insertmacro FUNSYNC_FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
          ${if} $R0 == 0
            DetailPrint `Waiting for "${PRODUCT_NAME}" to close.`
            Sleep 2000
          ${else}
            Goto funsync_not_running
          ${endIf}
        ${else}
          Goto funsync_not_running
        ${endIf}

        # App likely running with elevated permissions.
        # Ask user to close it manually
        ${if} $R1 > 1
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY funsync_loop
          Quit
        ${else}
          Goto funsync_loop
        ${endIf}
      funsync_not_running:
    ${endIf}
  ${endIf}
!macroend
