; BDCoder CLI: a Start menu and desktop shortcut that opens the CLI in its own
; window (BDCoder AI.exe --cli). The window draws Bangla, which Windows
; consoles cannot.
!macro customInstall
  CreateShortCut "$SMPROGRAMS\BDCoder CLI.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--cli" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  CreateShortCut "$DESKTOP\BDCoder CLI.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--cli" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\BDCoder CLI.lnk"
  Delete "$DESKTOP\BDCoder CLI.lnk"
!macroend
