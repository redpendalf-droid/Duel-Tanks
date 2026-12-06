#!/usr/bin/env node
/**
 * Скрипт сборки NSIS установщика для Tactical Tank Combat
 * 
 * Требования:
 * - NSIS 3.x установлен и доступен в PATH (makensis)
 * - Выполнен `pnpm build` для создания папки dist/
 * - Выполнен `node scripts/generate-assets.mjs` для создания ассетов
 */

import { execSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, '..');

function log(msg) {
  console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);
}

function logError(msg) {
  console.error(`[${new Date().toLocaleTimeString()}] ❌ ${msg}`);
}

function logSuccess(msg) {
  console.log(`[${new Date().toLocaleTimeString()}] ✅ ${msg}`);
}

function checkRequirements() {
  log('🔍 Проверка требований...');
  
  // Проверка dist папки
  const distPath = join(PROJECT_ROOT, 'dist');
  if (!existsSync(distPath)) {
    logError('Папка dist/ не найдена. Выполните: pnpm build');
    return false;
  }
  logSuccess('Папка dist/ найдена');
  
  // Проверка ассетов
  const assetsPath = join(PROJECT_ROOT, 'assets');
  const requiredAssets = ['icon.ico', 'welcome.bmp', 'icon.svg'];
  for (const asset of requiredAssets) {
    if (!existsSync(join(assetsPath, asset))) {
      logError(`Ассет не найден: assets/${asset}. Выполните: node scripts/generate-assets.mjs`);
      return false;
    }
  }
  logSuccess('Все ассеты найдены');
  
  // Проверка LICENSE.txt
  if (!existsSync(join(PROJECT_ROOT, 'LICENSE.txt'))) {
    logError('LICENSE.txt не найден');
    return false;
  }
  logSuccess('LICENSE.txt найден');
  
  // Проверка installer.nsi
  if (!existsSync(join(PROJECT_ROOT, 'installer.nsi'))) {
    logError('installer.nsi не найден');
    return false;
  }
  logSuccess('installer.nsi найден');
  
  // Проверка NSIS
  try {
    execSync('makensis /VERSION', { stdio: 'pipe' });
    logSuccess('NSIS (makensis) найден в PATH');
  } catch {
    logError('NSIS (makensis) не найден в PATH');
    log('Установите NSIS: https://nsis.sourceforge.io/Download');
    log('Или через winget: winget install NSIS.NSIS');
    log('Или через chocolatey: choco install nsis');
    return false;
  }
  
  return true;
}

function getVersion() {
  try {
    const packageJson = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf-8'));
    return packageJson.version;
  } catch {
    return '1.0.0';
  }
}

function buildInstaller() {
  log('🏗️  Начало сборки установщика...');
  
  const version = getVersion();
  const outputName = `TacticalTankCombat_Setup_${version}.exe`;
  
  try {
    // Компиляция NSIS скрипта
    const cmd = `makensis /DOUTPUT_NAME="${outputName}" /DPRODUCT_VERSION="${version}" installer.nsi`;
    log(`Выполнение: ${cmd}`);
    
    const result = execSync(cmd, {
      cwd: PROJECT_ROOT,
      stdio: 'inherit',
      encoding: 'utf-8'
    });
    
    logSuccess(`Установщик собран: ${outputName}`);
    
    // Проверяем результат
    const outputPath = join(PROJECT_ROOT, outputName);
    if (existsSync(outputPath)) {
      const stats = require('fs').statSync(outputPath);
      const sizeMB = (stats.size / 1024 / 1024).toFixed(2);
      logSuccess(`Размер: ${sizeMB} MB`);
      logSuccess(`Путь: ${outputPath}`);
    }
    
    return true;
  } catch (error) {
    logError(`Ошибка сборки: ${error.message}`);
    return false;
  }
}

function main() {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║  Tactical Tank Combat - NSIS Installer Builder          ║');
  console.log('╚══════════════════════════════════════════════════════════╝\n');
  
  if (!checkRequirements()) {
    console.log('\n❌ Требования не выполнены. Исправьте ошибки и повторите.');
    process.exit(1);
  }
  
  console.log('\n✅ Все требования выполнены\n');
  
  if (buildInstaller()) {
    console.log('\n🎉 Сборка завершена успешно!');
    process.exit(0);
  } else {
    console.log('\n💥 Сборка провалилась!');
    process.exit(1);
  }
}

main();
