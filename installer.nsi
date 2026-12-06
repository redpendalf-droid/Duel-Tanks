; Tactical Tank Combat - NSIS Installer Script
; Компилируется с помощью makensis.exe (NSIS 3.x)
; 
; Использование:
;   makensis installer.nsi
;   makensis /DPRODUCT_VERSION="1.0.0" /DOUTPUT_NAME="MyInstaller.exe" installer.nsi

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"

; --- Версия (можно переопределить через /DPRODUCT_VERSION="x.y.z") ---
!ifndef PRODUCT_VERSION
  !define PRODUCT_VERSION "1.0.0"
!endif

; --- Имя выходного файла (можно переопределить через /DOUTPUT_NAME="name.exe") ---
!ifndef OUTPUT_NAME
  !define OUTPUT_NAME "TacticalTankCombat_Setup_${PRODUCT_VERSION}.exe"
!endif

; --- Основные настройки ---
Name "Tactical Tank Combat"
OutFile "${OUTPUT_NAME}"
InstallDir "$PROGRAMFILES64\Tactical Tank Combat"
InstallDirRegKey HKCU "Software\TacticalTankCombat" "Install_Dir"
RequestExecutionLevel admin
Unicode true

; --- Метаданные ---
!define PRODUCT_PUBLISHER "Tactical Tank Combat Team"
!define PRODUCT_WEB_SITE "https://github.com/your-repo/tactical-tank-combat"
!define PRODUCT_DIR_REGKEY "Software\TacticalTankCombat"
!define PRODUCT_UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TacticalTankCombat"
!define PRODUCT_UNINST_ROOT_KEY "HKCU"

; --- Сжатие ---
SetCompressor /SOLID lzma
SetCompressorDictSize 32

; --- Страницы мастера ---
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "LICENSE.txt"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

; --- Языки ---
!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_LANGUAGE "English"

; --- Иконки ---
!define MUI_ICON "assets\icon.ico"
!define MUI_UNICON "assets\icon.ico"

; --- Настройки интерфейса ---
!define MUI_WELCOMEFINISHPAGE_BITMAP "assets\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "assets\welcome.bmp"

; ============================================================================
; СЕКЦИИ
; ============================================================================

Section "MainFiles" SEC_MAIN
  SectionIn RO
  SetOutPath "$INSTDIR"
  
  ; Копируем все файлы из dist
  File /r "dist\*.*"
  
  ; Создаем ярлык в меню Пуск
  CreateDirectory "$SMPROGRAMS\Tactical Tank Combat"
  CreateShortCut "$SMPROGRAMS\Tactical Tank Combat\Tactical Tank Combat.lnk" "$INSTDIR\index.html" "" "$INSTDIR\assets\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\Tactical Tank Combat\Uninstall.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\assets\icon.ico" 0
  
  ; Ярлык на рабочем столе (опционально)
  CreateShortCut "$DESKTOP\Tactical Tank Combat.lnk" "$INSTDIR\index.html" "" "$INSTDIR\assets\icon.ico" 0
  
  ; Записываем путь установки в реестр
  WriteRegStr HKCU "${PRODUCT_DIR_REGKEY}" "Install_Dir" "$INSTDIR"
  
  ; Информация для деинсталлятора
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "DisplayName" "Tactical Tank Combat"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "DisplayIcon" "$INSTDIR\assets\icon.ico"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "Publisher" "${PRODUCT_PUBLISHER}"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "URLInfoAbout" "${PRODUCT_WEB_SITE}"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "NoModify" "1"
  WriteRegStr ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}" "NoRepair" "1"
SectionEnd

Section "StartMenuShortcut" SEC_STARTMENU
  ; Этот раздел можно отключить пользователем
  CreateDirectory "$SMPROGRAMS\Tactical Tank Combat"
  CreateShortCut "$SMPROGRAMS\Tactical Tank Combat\Tactical Tank Combat.lnk" "$INSTDIR\index.html" "" "$INSTDIR\assets\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\Tactical Tank Combat\Uninstall.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\assets\icon.ico" 0
SectionEnd

Section "DesktopShortcut" SEC_DESKTOP
  ; Ярлык на рабочем столе
  CreateShortCut "$DESKTOP\Tactical Tank Combat.lnk" "$INSTDIR\index.html" "" "$INSTDIR\assets\icon.ico" 0
SectionEnd

; ============================================================================
; ФУНКЦИИ УСТАНОВКИ
; ============================================================================

Function .onInit
  ; Проверка на запуск от администратора (не обязательно, но хорошо для Program Files)
  ; UserInfo::GetAccountType
  ; Pop $0
  ; StrCmp $0 "Admin" 0 not_admin
  ;   MessageBox MB_ICONEXCLAMATION "Установка требует прав администратора. Пожалуйста, запустите установщик от имени администратора."
  ;   Abort
  ; not_admin:
FunctionEnd

Function .onInstSuccess
  ; Действия после успешной установки
  HideWindow
  MessageBox MB_YESNO|MB_ICONINFORMATION \
    "Установка завершена успешно!$\n$\nЗапустить Tactical Tank Combat сейчас?" \
    IDYES launch_game
  Abort
  launch_game:
  Exec '"$INSTDIR\index.html"'
FunctionEnd

; ============================================================================
; ДЕИНСТАЛЛЯТОР
; ============================================================================

Section "Uninstall"
  ; Удаляем ярлыки
  Delete "$SMPROGRAMS\Tactical Tank Combat\Tactical Tank Combat.lnk"
  Delete "$SMPROGRAMS\Tactical Tank Combat\Uninstall.lnk"
  Delete "$DESKTOP\Tactical Tank Combat.lnk"
  
  ; Удаляем папку меню Пуск если пуста
  RMDir "$SMPROGRAMS\Tactical Tank Combat"
  
  ; Удаляем файлы игры
  Delete "$INSTDIR\*.*"
  RMDir /r "$INSTDIR"
  
  ; Удаляем записи реестра
  DeleteRegKey ${PRODUCT_UNINST_ROOT_KEY} "${PRODUCT_UNINST_KEY}"
  DeleteRegKey HKCU "${PRODUCT_DIR_REGKEY}"
  
  ; Сообщение об удалении
  MessageBox MB_ICONINFORMATION "Tactical Tank Combat успешно удален!"
SectionEnd

Function un.onUninstSuccess
  HideWindow
  MessageBox MB_ICONINFORMATION "Tactical Tank Combat полностью удален с вашего компьютера."
FunctionEnd

; ============================================================================
; ЗАГРУЗЧИК (для больших установщиков)
; ============================================================================

; Если нужен загрузочный экран, раскомментируйте:
; !define MUI_CUSTOMFUNCTION_GUIINIT myGuiInit
; Function myGuiInit
;   ; Кастомная инициализация GUI
; FunctionEnd
