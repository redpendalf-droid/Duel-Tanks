#!/usr/bin/env node
/**
 * Создание простого установщика на основе .bat/.cmd скрипта
 * Не требует NSIS - работает сразу на любом Windows
 * 
 * Создает самораспаковывающийся архив (SFX) с помощью 7-Zip
 * или простой bat-файл для копирования файлов
 */

import { execSync } from 'child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, '..');

function log(msg) {
  console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);
}

function logSuccess(msg) {
  console.log(`[${new Date().toLocaleTimeString()}] ✅ ${msg}`);
}

function logError(msg) {
  console.error(`[${new Date().toLocaleTimeString()}] ❌ ${msg}`);
}

function getVersion() {
  try {
    const packageJson = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8'));
    return packageJson.version;
  } catch {
    return '1.0.0';
  }
}

function createBatchInstaller() {
  log('📝 Создание batch-установщика...');
  
  const version = getVersion();
  const outputDir = join(PROJECT_ROOT, 'installer-output');
  const installerDir = join(outputDir, `TacticalTankCombat_${version}`);
  
  // Очищаем и создаем папку
  if (existsSync(outputDir)) {
    execSync(`rmdir /s /q "${outputDir}"`, { stdio: 'ignore' });
  }
  mkdirSync(installerDir, { recursive: true });
  
  // Копируем dist
  execSync(`xcopy /E /I /Q "${join(PROJECT_ROOT, 'dist')}" "${join(installerDir, 'dist')}"`, { stdio: 'ignore' });
  
  // Копируем LICENSE
  execSync(`copy "${join(PROJECT_ROOT, 'LICENSE.txt')}" "${join(installerDir, 'LICENSE.txt')}"`, { stdio: 'ignore' });
  
  // Копируем README если есть
  if (existsSync(join(PROJECT_ROOT, 'README.md'))) {
    execSync(`copy "${join(PROJECT_ROOT, 'README.md')}" "${join(installerDir, 'README.md')}"`, { stdio: 'ignore' });
  }
  
  // Создаем install.bat
  const installBat = `@echo off
chcp 65001 >nul
title Tactical Tank Combat - Установка v${version}

echo.
echo ╔══════════════════════════════════════════════════════════╗
echo ║  Tactical Tank Combat - Установка v${version}              ║
echo ╚══════════════════════════════════════════════════════════╝
echo.

set "INSTALL_DIR=%PROGRAMFILES%\\Tactical Tank Combat"
set "START_MENU_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Tactical Tank Combat"
set "DESKTOP_DIR=%USERPROFILE%\\Desktop"

echo 📁 Папка установки: %INSTALL_DIR%
echo.

:: Проверка прав администратора
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo ⚠️  ВНИМАНИЕ: Установка в Program Files требует прав администратора!
    echo    Пожалуйста, запустите этот файл от имени администратора.
    echo.
    pause
    exit /b 1
)

:: Создание папки установки
if not exist "%INSTALL_DIR%" (
    mkdir "%INSTALL_DIR%" 2>nul
    if errorlevel 1 (
        echo ❌ Ошибка создания папки установки
        pause
        exit /b 1
    )
)

echo 📦 Копирование файлов...
xcopy /E /I /Q /Y "dist\\*" "%INSTALL_DIR%\\"
if errorlevel 1 (
    echo ❌ Ошибка копирования файлов
    pause
    exit /b 1
)

echo 🔗 Создание ярлыков...

:: Меню Пуск
if not exist "%START_MENU_DIR%" mkdir "%START_MENU_DIR%"
echo [InternetShortcut] > "%START_MENU_DIR%\\Tactical Tank Combat.url"
echo URL=file:///%INSTALL_DIR:\\=/%%/index.html >> "%START_MENU_DIR%\\Tactical Tank Combat.url"
echo IconFile=%INSTALL_DIR%\\assets\\icon.ico >> "%START_MENU_DIR%\\Tactical Tank Combat.url"
echo IconIndex=0 >> "%START_MENU_DIR%\\Tactical Tank Combat.url"

echo [InternetShortcut] > "%START_MENU_DIR%\\Удалить Tactical Tank Combat.url"
echo URL=file:///%INSTALL_DIR:\\=/%%/uninstall.bat >> "%START_MENU_DIR%\\Удалить Tactical Tank Combat.url"
echo IconFile=%INSTALL_DIR%\\assets\\icon.ico >> "%START_MENU_DIR%\\Удалить Tactical Tank Combat.url"
echo IconIndex=0 >> "%START_MENU_DIR%\\Удалить Tactical Tank Combat.url"

:: Рабочий стол
echo [InternetShortcut] > "%DESKTOP_DIR%\\Tactical Tank Combat.url"
echo URL=file:///%INSTALL_DIR:\\=/%%/index.html >> "%DESKTOP_DIR%\\Tactical Tank Combat.url"
echo IconFile=%INSTALL_DIR%\\assets\\icon.ico >> "%DESKTOP_DIR%\\Tactical Tank Combat.url"
echo IconIndex=0 >> "%DESKTOP_DIR%\\Tactical Tank Combat.url"

:: Создаем uninstall.bat в папке установки
echo @echo off > "%INSTALL_DIR%\\uninstall.bat"
echo chcp 65001 ^>nul >> "%INSTALL_DIR%\\uninstall.bat"
echo title Tactical Tank Combat - Удаление >> "%INSTALL_DIR%\\uninstall.bat"
echo echo. >> "%INSTALL_DIR%\\uninstall.bat"
echo echo ╔══════════════════════════════════════════════════════════╗ >> "%INSTALL_DIR%\\uninstall.bat"
echo echo ║  Tactical Tank Combat - Удаление                        ║ >> "%INSTALL_DIR%\\uninstall.bat"
echo echo ╚══════════════════════════════════════════════════════════╝ >> "%INSTALL_DIR%\\uninstall.bat"
echo echo. >> "%INSTALL_DIR%\\uninstall.bat"
echo set /p CONFIRM="⚠️  Вы уверены, что хотите удалить Tactical Tank Combat? (Y/N): " >> "%INSTALL_DIR%\\uninstall.bat"
echo if /i not "%%CONFIRM%"=="Y" ( >> "%INSTALL_DIR%\\uninstall.bat"
echo     echo Отмена. >> "%INSTALL_DIR%\\uninstall.bat"
echo     pause >> "%INSTALL_DIR%\\uninstall.bat"
echo     exit /b >> "%INSTALL_DIR%\\uninstall.bat"
echo ) >> "%INSTALL_DIR%\\uninstall.bat"
echo echo 🗑️  Удаление файлов... >> "%INSTALL_DIR%\\uninstall.bat"
echo rmdir /s /q "%INSTALL_DIR%" 2^>nul >> "%INSTALL_DIR%\\uninstall.bat"
echo echo 🔗 Удаление ярлыков... >> "%INSTALL_DIR%\\uninstall.bat"
echo del /q "%START_MENU_DIR%\\Tactical Tank Combat.url" 2^>nul >> "%INSTALL_DIR%\\uninstall.bat"
echo del /q "%START_MENU_DIR%\\Удалить Tactical Tank Combat.url" 2^>nul >> "%INSTALL_DIR%\\uninstall.bat"
echo del /q "%DESKTOP_DIR%\\Tactical Tank Combat.url" 2^>nul >> "%INSTALL_DIR%\\uninstall.bat"
echo rmdir "%START_MENU_DIR%" 2^>nul >> "%INSTALL_DIR%\\uninstall.bat"
echo echo. >> "%INSTALL_DIR%\\uninstall.bat"
echo echo ✅ Tactical Tank Combat успешно удален! >> "%INSTALL_DIR%\\uninstall.bat"
echo pause >> "%INSTALL_DIR%\\uninstall.bat"

:: Реестр для отображения в "Программы и компоненты"
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v DisplayName /t REG_SZ /d "Tactical Tank Combat" /f >nul 2>&1
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v UninstallString /t REG_SZ /d "\\"%INSTALL_DIR%\\uninstall.bat\\"" /f >nul 2>&1
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v DisplayIcon /t REG_SZ /d "%INSTALL_DIR%\\assets\\icon.ico" /f >nul 2>&1
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v DisplayVersion /t REG_SZ /d "${version}" /f >nul 2>&1
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v Publisher /t REG_SZ /d "Tactical Tank Combat Team" /f >nul 2>&1
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v NoModify /t REG_DWORD /d 1 /f >nul 2>&1
reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TacticalTankCombat" /v NoRepair /t REG_DWORD /d 1 /f >nul 2>&1

echo.
echo ✅ Установка завершена успешно!
echo.
echo 📁 Игра установлена в: %INSTALL_DIR%
echo 🔗 Ярлыки созданы в меню Пуск и на рабочем столе
echo 🗑️  Для удаления используйте "Удалить Tactical Tank Combat" в меню Пуск
echo.
set /p LAUNCH="🚀 Запустить игру сейчас? (Y/N): "
if /i "%LAUNCH%"=="Y" (
    start "" "%INSTALL_DIR%\\index.html"
)
echo.
pause
`;

  writeFileSync(join(installerDir, 'install.bat'), installBat);
  
  // Создаем запускатор игры
  const launchBat = `@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" "index.html"
`;
  writeFileSync(join(installerDir, 'Play Tactical Tank Combat.bat'), launchBat);
  
  // Создаем README для установщика
  const readmeInstaller = `# Tactical Tank Combat v${version} - Установщик

## Установка

1. Запустите \`install.bat\` **от имени администратора** (правый клик → "Запуск от имени администратора")
2. Следуйте инструкциям на экране
3. После установки игра будет доступна в меню Пуск и на рабочем столе

## Запуск

- Через меню Пуск: **Tactical Tank Combat**
- Через рабочий стол: ярлык **Tactical Tank Combat**
- Напрямую: \`Play Tactical Tank Combat.bat\` в папке установки

## Удаление

- Через меню Пуск: **Удалить Tactical Tank Combat**
- Через "Программы и компоненты" в настройках Windows
- Напрямую: \`uninstall.bat\` в папке установки

## Требования

- Windows 10/11 (64-bit)
- Современный браузер с поддержкой WebGL 2 (Chrome, Firefox, Edge, Opera)
- Видеокарта с поддержкой WebGL 2

## Поддержка

GitHub: https://github.com/your-repo/tactical-tank-combat

---
Tactical Tank Combat Team © 2025
`;
  writeFileSync(join(installerDir, 'README-INSTALLER.md'), readmeInstaller);
  
  // Копируем иконку в корень установщика для наглядности
  if (existsSync(join(PROJECT_ROOT, 'assets', 'icon.ico'))) {
    execSync(`copy "${join(PROJECT_ROOT, 'assets', 'icon.ico')}" "${join(installerDir, 'icon.ico')}"`, { stdio: 'ignore' });
  }
  
  logSuccess(`Batch-установщик создан в: ${installerDir}`);
  
  // Пытаемся создать SFX архив с 7-Zip если доступен
  try {
    execSync('7z --version', { stdio: 'ignore' });
    log('📦 Создание SFX архива (7-Zip)...');
    
    const sfxOutput = join(outputDir, `TacticalTankCombat_Setup_${version}.exe`);
    const cmd = `7z a -sfx7z.sfx "${sfxOutput}" "${installerDir}\\*" -r`;
    execSync(cmd, { stdio: 'inherit', cwd: PROJECT_ROOT });
    
    logSuccess(`SFX установщик создан: ${sfxOutput}`);
    log('   Это самораспаковывающийся EXE - просто запустите его!');
  } catch {
    log('ℹ️  7-Zip не найден, SFX архив не создан');
    log('   Установите 7-Zip для создания единого EXE файла: https://7-zip.org/');
    log(`   Можно использовать папку: ${installerDir}`);
  }
  
  return installerDir;
}

function main() {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║  Tactical Tank Combat - Simple Installer Creator        ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');
  
  // Проверки
  if (!existsSync(join(PROJECT_ROOT, 'dist'))) {
    logError('Папка dist/ не найдена. Выполните: pnpm build');
    process.exit(1);
  }
  
  createBatchInstaller();
  
  console.log('\n🎉 Готово! Простой установщик создан.');
  console.log('   Он работает без NSIS, просто запустите install.bat от админа.');
}

main();
