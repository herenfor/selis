; Register as an EPUB candidate, never overwrite .epub's default or UserChoice.
; We intentionally do not use Tauri's APP_ASSOCIATE default-association macro.
Var /GLOBAL SelisLegacyInstallDir
Var /GLOBAL SelisLegacyHasKey

; Strip optional outer quotes and a single trailing backslash from a path register.
!macro SelisNormalizeDir outVar
  StrCpy $R9 ${outVar} 1
  ${If} $R9 == '"'
    StrCpy ${outVar} ${outVar} "" 1
  ${EndIf}
  StrCpy $R9 ${outVar} 1 -1
  ${If} $R9 == '"'
    StrCpy ${outVar} ${outVar} -1
  ${EndIf}
  StrCpy $R9 ${outVar} 1 -1
  ${If} $R9 == '\'
    StrCpy ${outVar} ${outVar} -1
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $SelisLegacyInstallDir ""
  StrCpy $SelisLegacyHasKey 0
  !if "${BUNDLEID}" == "dev.epubreader.app"
    ; Detect legacy "EPUB Reader" installation (0.1.x-0.4.34) before copying new files.
    ; Never delete files here: only stop a running legacy process if its directory differs
    ; from the new $INSTDIR so a cancelled or failed install cannot break the old copy.
    ReadRegStr $R0 HKCU "${WINDOWSUNINSTKEY}\EPUB Reader" "InstallLocation"
    ReadRegStr $R1 HKCU "${WINDOWSUNINSTKEY}\EPUB Reader" "UninstallString"
    ${If} $R0 != ""
    ${OrIf} $R1 != ""
      StrCpy $SelisLegacyHasKey 1
      ${If} $R0 == ""
        ReadRegStr $R0 HKCU "${MANUKEY}\EPUB Reader" ""
      ${EndIf}
      ${If} $R0 != ""
        !insertmacro SelisNormalizeDir $R0
        StrCpy $SelisLegacyInstallDir $R0
        StrCpy $R2 $INSTDIR
        !insertmacro SelisNormalizeDir $R2
        ${If} $SelisLegacyInstallDir != $R2
          ${If} ${FileExists} "$SelisLegacyInstallDir\${MAINBINARYNAME}.exe"
            !insertmacro CheckIfAppIsRunning "$SelisLegacyInstallDir\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !if "${BUNDLEID}" == "dev.epubreader.app"
    ${If} $SelisLegacyHasKey = 1
      StrCpy $R2 $INSTDIR
      !insertmacro SelisNormalizeDir $R2
      ${If} $SelisLegacyInstallDir != ""
      ${AndIf} $SelisLegacyInstallDir != $R2
        ; Retarget existing shortcuts that pointed to the legacy install directory.
        ; In-app /UPDATE mode skips Tauri's shortcut creation, so existing SeLis.lnk
        ; shortcuts must be updated here before uninstalling the legacy directory.
        !insertmacro IsShortcutTarget "$SMPROGRAMS\SeLis.lnk" "$SelisLegacyInstallDir\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          !insertmacro SetShortcutTarget "$SMPROGRAMS\SeLis.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
          !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\SeLis.lnk"
        ${EndIf}
        !insertmacro IsShortcutTarget "$SMPROGRAMS\EPUB Reader.lnk" "$SelisLegacyInstallDir\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          ${IfNot} ${FileExists} "$SMPROGRAMS\SeLis.lnk"
            Rename "$SMPROGRAMS\EPUB Reader.lnk" "$SMPROGRAMS\SeLis.lnk"
            !insertmacro SetShortcutTarget "$SMPROGRAMS\SeLis.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
            !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\SeLis.lnk"
          ${Else}
            !insertmacro UnpinShortcut "$SMPROGRAMS\EPUB Reader.lnk"
            Delete "$SMPROGRAMS\EPUB Reader.lnk"
          ${EndIf}
        ${EndIf}

        !insertmacro IsShortcutTarget "$DESKTOP\SeLis.lnk" "$SelisLegacyInstallDir\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          !insertmacro SetShortcutTarget "$DESKTOP\SeLis.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
          !insertmacro SetLnkAppUserModelId "$DESKTOP\SeLis.lnk"
        ${EndIf}
        !insertmacro IsShortcutTarget "$DESKTOP\EPUB Reader.lnk" "$SelisLegacyInstallDir\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          ${IfNot} ${FileExists} "$DESKTOP\SeLis.lnk"
            Rename "$DESKTOP\EPUB Reader.lnk" "$DESKTOP\SeLis.lnk"
            !insertmacro SetShortcutTarget "$DESKTOP\SeLis.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
            !insertmacro SetLnkAppUserModelId "$DESKTOP\SeLis.lnk"
          ${Else}
            !insertmacro UnpinShortcut "$DESKTOP\EPUB Reader.lnk"
            Delete "$DESKTOP\EPUB Reader.lnk"
          ${EndIf}
        ${EndIf}

        ; Synchronously uninstall the legacy copy in silent + update mode so it never
        ; prompts or touches %APPDATA%/%LOCALAPPDATA%\dev.epubreader.app.
        ${If} ${FileExists} "$SelisLegacyInstallDir\uninstall.exe"
          ExecWait '"$SelisLegacyInstallDir\uninstall.exe" /S /UPDATE _?=$SelisLegacyInstallDir'
          Delete "$SelisLegacyInstallDir\uninstall.exe"
          ${If} ${FileExists} "$SelisLegacyInstallDir\uninstall.exe"
            Sleep 300
            Delete /REBOOTOK "$SelisLegacyInstallDir\uninstall.exe"
          ${EndIf}
          ; Non-recursive RMDir: only removes the legacy folder if empty.
          RMDir "$SelisLegacyInstallDir"
          ${If} ${FileExists} "$SelisLegacyInstallDir\*.*"
            RMDir /REBOOTOK "$SelisLegacyInstallDir"
          ${EndIf}
        ${EndIf}
      ${Else}
        ; Same-directory install: keep newly copied files, only retire legacy shortcuts.
        !insertmacro IsShortcutTarget "$SMPROGRAMS\EPUB Reader.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          ${IfNot} ${FileExists} "$SMPROGRAMS\SeLis.lnk"
            Rename "$SMPROGRAMS\EPUB Reader.lnk" "$SMPROGRAMS\SeLis.lnk"
            !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\SeLis.lnk"
          ${Else}
            !insertmacro UnpinShortcut "$SMPROGRAMS\EPUB Reader.lnk"
            Delete "$SMPROGRAMS\EPUB Reader.lnk"
          ${EndIf}
        ${EndIf}
        !insertmacro IsShortcutTarget "$DESKTOP\EPUB Reader.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        Pop $R0
        ${If} $R0 = 1
          ${IfNot} ${FileExists} "$DESKTOP\SeLis.lnk"
            Rename "$DESKTOP\EPUB Reader.lnk" "$DESKTOP\SeLis.lnk"
            !insertmacro SetLnkAppUserModelId "$DESKTOP\SeLis.lnk"
          ${Else}
            !insertmacro UnpinShortcut "$DESKTOP\EPUB Reader.lnk"
            Delete "$DESKTOP\EPUB Reader.lnk"
          ${EndIf}
        ${EndIf}
      ${EndIf}

      ; Clean up legacy uninstall/location/autostart keys so Apps & Features lists only SeLis.
      DeleteRegKey HKCU "${WINDOWSUNINSTKEY}\EPUB Reader"
      DeleteRegKey HKCU "${MANUKEY}\EPUB Reader"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "EPUB Reader"
    ${EndIf}
  !endif

  WriteRegStr SHCTX "Software\Classes\${BUNDLEID}.epub" "" "EPUB eBook"
  WriteRegStr SHCTX "Software\Classes\${BUNDLEID}.epub\DefaultIcon" "" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr SHCTX "Software\Classes\${BUNDLEID}.epub\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\Classes\.epub\OpenWithProgids" "${BUNDLEID}.epub" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".epub" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\${BUNDLEID}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\${BUNDLEID}\Capabilities" "ApplicationDescription" "EPUB eBook reader"
  WriteRegStr SHCTX "Software\${BUNDLEID}\Capabilities\FileAssociations" ".epub" "${BUNDLEID}.epub"
  WriteRegStr SHCTX "Software\RegisteredApplications" "${BUNDLEID}" "Software\${BUNDLEID}\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; An old uninstaller must not unregister a newer installation at another path.
  ReadRegStr $R0 SHCTX "Software\Classes\${BUNDLEID}.epub\shell\open\command" ""
  StrCmp $R0 '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"' 0 epub_associations_done
    DeleteRegValue SHCTX "Software\Classes\.epub\OpenWithProgids" "${BUNDLEID}.epub"
    DeleteRegKey SHCTX "Software\Classes\${BUNDLEID}.epub"
    DeleteRegValue SHCTX "Software\RegisteredApplications" "${BUNDLEID}"
    DeleteRegKey SHCTX "Software\${BUNDLEID}\Capabilities"
    ReadRegStr $R0 SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" ""
    StrCmp $R0 '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"' 0 epub_associations_done
      DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  epub_associations_done:
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ; Offer to remove this user's data after the program files are gone.
  ; Never during an in-app update ($UpdateMode=1), a silent uninstall,
  ; or when the uninstall confirmation checkbox was already checked.
  ${If} $UpdateMode <> 1
  ${AndIf} $DeleteAppDataCheckboxState <> 1
    IfSilent selis_keep_app_data
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
      "是否同时删除 SeLis 的阅读数据？$\r$\n$\r$\n书架、阅读进度、笔记、书签、设置和字体都会被删除，且无法恢复。$\r$\n$\r$\nDelete SeLis reading data as well?$\r$\nShelf, progress, notes, bookmarks, settings and fonts will be removed permanently." \
      IDNO selis_keep_app_data
    RMDir /r "$APPDATA\${BUNDLEID}"
    RMDir /r "$LOCALAPPDATA\${BUNDLEID}"
    selis_keep_app_data:
  ${EndIf}
!macroend
