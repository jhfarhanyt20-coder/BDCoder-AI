; BDCoder AI installer additions.
;
; 1. Old install: up to 0.3.35 the app was installed under its old package name
;    (%LOCALAPPDATA%\Programs\vibe-core, app id ai.vibecoder.app). After this
;    installer has put the new app in place, the old copy is uninstalled
;    silently so Windows does not list BDCoder AI twice. Its data is NOT
;    removed (no --delete-app-data): ~/.vibe and %APPDATA%\vibe-core stay, and
;    the new app copies them once into ~/.bdcoder and %APPDATA%\bdcoder-ai on
;    its first start. The old uninstaller deletes the shortcuts that share our
;    names, so they are put back afterwards.
; 2. BDCoder CLI: a Start menu and desktop shortcut that opens the CLI in its
;    own window (BDCoder AI.exe --cli). The window draws Bangla, which Windows
;    consoles cannot.
!define BD_OLD_APP_GUID "d80edfce-df9d-5b06-98e5-7bc7479cc4dd"
!macro bdcoderRemoveOldVibeInstall
  Var /GLOBAL bdOldDir
  Var /GLOBAL bdFind
  Var /GLOBAL bdUninst
  Var /GLOBAL bdCode
  Var /GLOBAL bdHadDesktop
  Var /GLOBAL bdHadStart
  ReadEnvStr $bdOldDir LOCALAPPDATA
  StrCpy $bdOldDir "$bdOldDir\Programs\vibe-core"
  ${If} "$bdOldDir" != "$INSTDIR"
  ${AndIf} ${FileExists} "$bdOldDir\*.*"
    ; Remember which of our shortcuts exist now (the old uninstaller removes same-named ones).
    StrCpy $bdHadDesktop "0"
    StrCpy $bdHadStart "0"
    ${If} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
      StrCpy $bdHadDesktop "1"
    ${EndIf}
    ${If} ${FileExists} "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      StrCpy $bdHadStart "1"
    ${EndIf}
    ClearErrors
    FindFirst $bdFind $bdUninst "$bdOldDir\Uninstall *.exe"
    ${IfNot} ${Errors}
    ${AndIf} "$bdUninst" != ""
      ; Same flags electron-builder uses for an old uninstaller: keep data and
      ; shortcuts; _?= runs it in place and waits for it.
      ExecWait '"$bdOldDir\$bdUninst" /S /currentuser --keep-shortcuts --updated _?=$bdOldDir' $bdCode
    ${EndIf}
    FindClose $bdFind
    RMDir /r "$bdOldDir"
    ; Re-point them at the new app: a kept shortcut may still aim at the old folder.
    ${If} $bdHadDesktop == "1"
      Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
      CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
    ${EndIf}
    ${If} $bdHadStart == "1"
      Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      CreateShortCut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
    ${EndIf}
  ${EndIf}
  ; The old uninstaller runs with --updated, which keeps its own Windows
  ; "Apps" entry. Once the old folder is gone, drop that entry (and the
  ; matching install-location key) so BDCoder AI is not listed twice. The id
  ; is fixed: electron-builder derives it from the old app id ai.vibecoder.app.
  ; This also cleans PCs where 0.3.36 already replaced the old folder.
  ${IfNot} ${FileExists} "$bdOldDir\*.*"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${BD_OLD_APP_GUID}"
    DeleteRegKey HKCU "Software\${BD_OLD_APP_GUID}"
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro bdcoderRemoveOldVibeInstall
  CreateShortCut "$SMPROGRAMS\BDCoder CLI.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--cli" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
  CreateShortCut "$DESKTOP\BDCoder CLI.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--cli" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\BDCoder CLI.lnk"
  Delete "$DESKTOP\BDCoder CLI.lnk"
!macroend
