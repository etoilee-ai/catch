; Catch's steps in Tauri's NSIS installer (`bundle.windows.nsis.installerHooks`).

; Uninstalling removes the `Path` entry settings added for the command (ADR-0015 §3). The command
; itself does it, through the engine that added it: NSIS strings stop at 1024 characters, so
; editing `Path` here could cut a long one short, and only the engine knows which entry Catch
; recorded. It runs before the files go, since it is one of them; cancelling Tauri's next prompt
; to close a running Catch then leaves the app installed without its entry, which settings show
; and can add again. An update installs over the app and keeps it. `bin\` holds only the command,
; whose name follows the channel.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ClearErrors
    FindFirst $0 $1 "$INSTDIR\bin\*.exe"
    ${IfNot} ${Errors}
      ; It fails when the entry is no longer Catch's or Path cannot be read, and changes nothing
      ; then; the uninstall goes on either way.
      nsExec::Exec '"$INSTDIR\bin\$1" remove-from-path'
      Pop $2
    ${EndIf}
    FindClose $0
  ${EndIf}
!macroend
