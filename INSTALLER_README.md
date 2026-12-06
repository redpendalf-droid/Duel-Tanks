# Tactical Tank Combat - Installer System

Этот проект включает две системы создания установщиков:

## 1. Профессиональный NSIS установщик (Рекомендуемый)

Создает полноценный `.exe` установщик с:
- Мастер установки с приветственным экраном, лицензией, выбором папки
- Ярлыки в меню Пуск и на рабочем столе
- Запись в "Программы и компоненты" Windows
- Деинсталлятор
- Поддержка нескольких языков (RU/EN)
- Сжатие LZMA

### Требования
- **NSIS 3.x** - [Скачать](https://nsis.sourceforge.io/Download)
- Установленный в PATH (команда `makensis` должна работать)

### Установка NSIS
```powershell
# Через winget (Windows 10/11)
winget install NSIS.NSIS

# Через Chocolatey
choco install nsis

# Через Scoop
scoop install nsis
```

### Сборка
```bash
# Полная сборка (проект + ассеты + установщик)
pnpm installer:full

# Или по шагам:
pnpm build              # Сборка проекта в dist/
pnpm assets:generate    # Генерация иконок и bitmap
pnpm installer:build    # Компиляция NSIS скрипта
```

### Результат
`TacticalTankCombat_Setup_1.0.0.exe` - готовый к распространению установщик (~5-10 MB)

### Настройка версии
Версия берется из `package.json`. Можно переопределить:
```bash
makensis /DPRODUCT_VERSION="2.0.0" /DOUTPUT_NAME="CustomName.exe" installer.nsi
```

---

## 2. Простой Batch-установщик (Без зависимостей)

Работает **сразу** на любом Windows без установки дополнительных инструментов.

### Особенности
- Копирует файлы в `C:\Program Files\Tactical Tank Combat`
- Создает ярлыки в меню Пуск и на рабочем столе
- Регистрируется в "Программы и компоненты"
- Включает деинсталлятор (`uninstall.bat`)
- Не требует NSIS или 7-Zip

### Сборка
```bash
pnpm installer:simple
```

### Результат
Папка `installer-output/TacticalTankCombat_1.0.0/` со следующими файлами:
```
TacticalTankCombat_1.0.0/
├── dist/                    # Файлы игры
├── install.bat              # Запустите ОТ ИМЕНИ АДМИНИСТРАТОРА
├── uninstall.bat            # Создается при установке
├── Play Tactical Tank Combat.bat
├── icon.ico
├── LICENSE.txt
└── README-INSTALLER.md
```

### Использование
1. Скопируйте папку `TacticalTankCombat_1.0.0` на целевой компьютер
2. Запустите `install.bat` **правой кнопкой → "Запуск от имени администратора"**
3. Следуйте инструкциям

### Создание единого EXE (опционально)
Если установлен **7-Zip** (`7z` в PATH), скрипт автоматически создаст самораспаковывающийся архив:
```bash
# Установите 7-Zip: https://7-zip.org/
# Затем:
pnpm installer:simple
```
Результат: `installer-output/TacticalTankCombat_Setup_1.0.0.exe`

---

## Структура файлов установщика

```
├── installer.nsi              # NSIS скрипт (профессиональный)
├── installer-output/          # Результат простого установщика
├── assets/                    # Иконки и bitmap для NSIS
│   ├── icon.svg              # Исходник иконки
│   ├── welcome.svg           # Исходник приветственного экрана
│   ├── icon.ico              # Сгенерированная иконка (256x256)
│   ├── welcome.bmp           # Приветственный экран (150x57)
│   └── icon-*.png            # PNG иконки разных размеров
├── scripts/
│   ├── generate-assets.mjs   # Генерация ассетов из SVG
│   ├── build-installer.mjs   # Сборка NSIS установщика
│   └── create-simple-installer.mjs # Создание batch-установщика
├── LICENSE.txt               # Лицензия (показывается в NSIS)
└── dist/                     # Собранная игра (после pnpm build)
```

---

## Рекомендации по распространению

### Для игроков (простой способ)
Используйте **простой batch-установщик**:
- Заархивируйте папку `installer-output/TacticalTankCombat_1.0.0` в ZIP
- Раздавайте ZIP архив
- Игроки распаковывают и запускают `install.bat` от админа

### Для профессионального распространения
Используйте **NSIS установщик**:
- Один `.exe` файл
- Привычный интерфейс установки
- Поддержка автоматической установки (`/S` флаг)
- Цифровая подпись (если есть сертификат)

### Автоматическая установка (NSIS)
```bash
# Тихая установка без UI
TacticalTankCombat_Setup_1.0.0.exe /S /D=C:\Games\TankCombat

# Тихая установка с настройками по умолчанию
TacticalTankCombat_Setup_1.0.0.exe /S
```

---

## Настройка под свой проект

### Изменение информации об игре
Отредактируйте `installer.nsi`:
```nsis
!define PRODUCT_PUBLISHER "Ваше Имя/Команда"
!define PRODUCT_WEB_SITE "https://ваш-сайт.com"
```

### Изменение иконки
1. Замените `assets/icon.svg` на свою (256x256 рекомендуется)
2. Запустите `pnpm assets:generate`

### Изменение приветственного экрана
1. Отредактируйте `assets/welcome.svg` (размер 150x57)
2. Запустите `pnpm assets:generate`

### Добавление файлов в установку
В `installer.nsi` секция `MainFiles`:
```nsis
File /r "dist\*.*"           # Уже есть
File "путь\к\файлу.txt"      # Добавить отдельный файл
File /r "доп_папка\*.*"      # Добавить папку
```

---

## Troubleshooting

### NSIS: "Invalid command line"
- Проверьте кавычки в параметрах `/D`
- Используйте прямые слэши в путях

### NSIS: "File not found: dist\*.*"
- Выполните `pnpm build` перед сборкой установщика

### Batch: "Отказано в доступе"
- Запустите `install.bat` от имени администратора
- Проверьте, не заблокирован ли файл антивирусом

### Batch: Ярлыки не работают
- Убедитесь, что `index.html` открывается в браузере по двойному клику
- Проверьте ассоциации `.html` файлов в Windows

### Игра не запускается после установки
- Требуется современный браузер с WebGL 2
- Проверьте консоль браузера (F12) на ошибки
- Убедитесь, что все файлы из `dist/` скопировались

---

## Лицензия установщика

NSIS скрипт и batch скрипты - MIT License.
Можете свободно использовать и модифицировать для своих проектов.

Third-party:
- NSIS (zlib/libpng license)
- 7-Zip (GNU LGPL) - только для создания SFX
