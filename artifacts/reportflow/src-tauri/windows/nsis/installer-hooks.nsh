; ReportFlow NSIS installer hooks
; Provides clean install option and uninstaller data removal prompt.

; ── Pre-install: offer clean install ──────────────────────────────────────────
!macro NSIS_HOOK_PREINSTALL
    MessageBox MB_YESNO|MB_ICONQUESTION \
        "Do you want to perform a clean install?$\r$\n$\r$\n$\ \
        YES = Remove all previous data (reports, settings, voice model)$\r$\n$\ \
        NO = Keep existing data (upgrade only)" \
        IDNO skipCleanInstall

    ; Remove user data directories for a fresh start
    RMDir /r "$APPDATA\ReportFlow"
    RMDir /r "$USERPROFILE\.reportflow"
    RMDir /r "$USERPROFILE\.cache\huggingface\hub\models--ysdede--medasr-onnx*"
    RMDir /r "$USERPROFILE\.cache\huggingface\hub\models--google--medasr*"
    RMDir /r "$USERPROFILE\.cache\huggingface\hub\models--csukuangfj--sherpa-onnx-medasr*"
    skipCleanInstall:
!macroend

; ── Post-install: no action needed ───────────────────────────────────────────
!macro NSIS_HOOK_POSTINSTALL
    ; Nothing to do after install
!macroend

; ── Pre-uninstall: no action needed ──────────────────────────────────────────
!macro NSIS_HOOK_PREUNINSTALL
    ; Nothing to do before uninstall removes files
!macroend

; ── Post-uninstall: prompt to remove user data ───────────────────────────────
!macro NSIS_HOOK_POSTUNINSTALL
    MessageBox MB_YESNO|MB_ICONQUESTION \
        "ReportFlow has been uninstalled.$\r$\n$\r$\n$\ \
        Do you want to remove all user data?$\r$\n$\r$\n$\ \
        This includes all reports, settings, and the voice model (~400 MB)." \
        IDNO skipDataRemoval

    RMDir /r "$APPDATA\ReportFlow"
    RMDir /r "$USERPROFILE\.reportflow"
    RMDir /r "$USERPROFILE\.cache\huggingface\hub\models--ysdede--medasr-onnx*"
    RMDir /r "$USERPROFILE\.cache\huggingface\hub\models--google--medasr*"
    RMDir /r "$USERPROFILE\.cache\huggingface\hub\models--csukuangfj--sherpa-onnx-medasr*"
    skipDataRemoval:
!macroend
