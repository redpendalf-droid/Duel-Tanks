#!/usr/bin/env node
/**
 * Генерация ассетов для NSIS установщика
 * Создает icon.ico и welcome.bmp из SVG исходников
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, '..');
const ASSETS_DIR = join(PROJECT_ROOT, 'assets');

async function generateAssets() {
  console.log('🎨 Генерация ассетов для NSIS установщика...\n');

  // Убеждаемся что папка assets существует
  if (!existsSync(ASSETS_DIR)) {
    mkdirSync(ASSETS_DIR, { recursive: true });
  }

  // 1. Генерация icon.ico (множественные размеры)
  console.log('📦 Создание icon.ico...');
  const iconSvg = readFileSync(join(ASSETS_DIR, 'icon.svg'));
  
  const iconSizes = [16, 24, 32, 48, 64, 128, 256];
  const iconBuffers = [];
  
  for (const size of iconSizes) {
    const buffer = await sharp(iconSvg)
      .resize(size, size, { fit: 'contain', background: { r: 11, g: 21, b: 18, alpha: 1 } })
      .png()
      .toBuffer();
    iconBuffers.push(buffer);
    console.log(`  ✓ ${size}x${size}`);
  }

  // Sharp не может напрямую создавать .ico с множественными размерами
  // Используем простой подход - создаем 256x256 ICO
  const icoBuffer = await sharp(iconSvg)
    .resize(256, 256, { fit: 'contain', background: { r: 11, g: 21, b: 18, alpha: 1 } })
    .png()
    .toBuffer();
  
  // Создаем ICO заголовок вручную для 256x256 PNG
  const icoHeader = Buffer.alloc(6);
  icoHeader.writeUInt16LE(0, 0); // Reserved
  icoHeader.writeUInt16LE(1, 2); // Type (1 = ICO)
  icoHeader.writeUInt16LE(1, 4); // Count
  
  const icoDirEntry = Buffer.alloc(16);
  icoDirEntry.writeUInt8(0, 0); // Width (0 = 256)
  icoDirEntry.writeUInt8(0, 1); // Height (0 = 256)
  icoDirEntry.writeUInt8(0, 2); // Color count
  icoDirEntry.writeUInt8(0, 3); // Reserved
  icoDirEntry.writeUInt16LE(1, 4); // Planes
  icoDirEntry.writeUInt16LE(32, 6); // Bit count
  icoDirEntry.writeUInt32LE(icoBuffer.length, 8); // Size
  icoDirEntry.writeUInt32LE(6 + 16, 12); // Offset
  
  const finalIco = Buffer.concat([icoHeader, icoDirEntry, icoBuffer]);
  writeFileSync(join(ASSETS_DIR, 'icon.ico'), finalIco);
  console.log('  ✓ icon.ico создан');

  // 2. Генерация welcome.bmp (150x57 для NSIS)
  console.log('\n🖼️  Создание welcome.bmp...');
  const welcomeSvg = readFileSync(join(ASSETS_DIR, 'welcome.svg'));
  
  // Sharp не поддерживает BMP выход, создаем через canvas или используем PNG и конвертируем
  // Для простоты создаем PNG и переименуем (NSIS принимает PNG как bitmap в новых версиях)
  // Но лучше создать настоящий BMP - используем raw pixel data
  const { data, info } = await sharp(welcomeSvg)
    .resize(150, 57, { fit: 'fill', background: { r: 11, g: 21, b: 18 } })
    .raw()
    .toBuffer({ resolveWithObject: true });
  
  // Создаем BMP файл вручную (24-bit)
  const width = info.width;
  const height = info.height;
  const bytesPerPixel = 3; // 24-bit
  const rowSize = Math.floor((bytesPerPixel * width + 3) / 4) * 4; // выравнивание по 4 байта
  const imageSize = rowSize * height;
  const fileSize = 14 + 40 + imageSize; // заголовок файла + заголовок инфо + данные
  
  const bmpBuffer = Buffer.alloc(fileSize);
  
  // BMP File Header (14 байт)
  bmpBuffer.write('BM', 0, 2); // Signature
  bmpBuffer.writeUInt32LE(fileSize, 2); // File size
  bmpBuffer.writeUInt16LE(0, 6); // Reserved
  bmpBuffer.writeUInt16LE(0, 8); // Reserved
  bmpBuffer.writeUInt32LE(14 + 40, 10); // Offset to pixel data
  
  // DIB Header (BITMAPINFOHEADER - 40 байт)
  bmpBuffer.writeUInt32LE(40, 14); // Header size
  bmpBuffer.writeUInt32LE(width, 18); // Width
  bmpBuffer.writeUInt32LE(height, 22); // Height (positive = bottom-up)
  bmpBuffer.writeUInt16LE(1, 26); // Planes
  bmpBuffer.writeUInt16LE(24, 28); // Bits per pixel
  bmpBuffer.writeUInt32LE(0, 30); // Compression (BI_RGB)
  bmpBuffer.writeUInt32LE(imageSize, 34); // Image size
  bmpBuffer.writeUInt32LE(2835, 38); // X pixels per meter (72 DPI)
  bmpBuffer.writeUInt32LE(2835, 42); // Y pixels per meter
  bmpBuffer.writeUInt32LE(0, 46); // Colors used
  bmpBuffer.writeUInt32LE(0, 50); // Important colors
  
  // Pixel data (BGR, bottom-up)
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // bottom-up
    for (let x = 0; x < width; x++) {
      const srcIdx = (srcY * width + x) * 3; // RGB
      const dstIdx = 54 + y * rowSize + x * 3;
      // RGB -> BGR
      bmpBuffer[dstIdx] = data[srcIdx + 2];     // B
      bmpBuffer[dstIdx + 1] = data[srcIdx + 1]; // G
      bmpBuffer[dstIdx + 2] = data[srcIdx];     // R
    }
    // Padding bytes already zero from Buffer.alloc
  }
  
  writeFileSync(join(ASSETS_DIR, 'welcome.bmp'), bmpBuffer);
  console.log('  ✓ welcome.bmp создан (150x57, 24-bit)');

  // 3. Также создаем иконки разных размеров для информации
  console.log('\n📱 Создание PNG иконок разных размеров...');
  for (const size of [16, 32, 48, 64, 128, 256]) {
    const pngBuffer = await sharp(iconSvg)
      .resize(size, size, { fit: 'contain', background: { r: 11, g: 21, b: 18, alpha: 1 } })
      .png()
      .toBuffer();
    writeFileSync(join(ASSETS_DIR, `icon-${size}.png`), pngBuffer);
  }
  console.log('  ✓ PNG иконки созданы');

  console.log('\n✅ Все ассеты успешно сгенерированы в папке assets/');
  console.log('   - icon.ico (для NSIS)');
  console.log('   - welcome.bmp (150x57 для NSIS)');
  console.log('   - icon-*.png (дополнительные размеры)');
}

generateAssets().catch(err => {
  console.error('❌ Ошибка:', err);
  process.exit(1);
});
