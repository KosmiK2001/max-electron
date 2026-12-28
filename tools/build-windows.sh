#!/usr/bin/env bash
# Сборка portable-версии MAX Desktop для Windows (win32-x64) из Linux.
#
# Что делает: берёт официальный prebuilt-архив Electron для win32-x64
# (тот же движок, что и в Linux-ebuild), кладёт наше приложение в
# resources/app, переименовывает electron.exe в MAX.exe и, если есть wine +
# rcedit, вшивает иконку и версию в ресурсы exe. На выходе — папка и zip,
# которые запускаются на Windows без установки (portable).
#
# Требования: curl, unzip, zip, ImageMagick (convert). Опционально: wine +
# rcedit (иконка/версия exe), без них exe останется с иконкой Electron.
#
# Переменные окружения:
#   ELECTRON_VERSION  версия Electron (по умолчанию 44.9.0 — как в ebuild)
#   ELECTRON_CACHE    куда качать архив Electron (по умолчанию ~/.cache/electron-win)
#   ELECTRON_ZIP      готовый electron-v<ver>-win32-x64.zip (не качать)
#   RCEDIT            путь к rcedit-x64.exe (по умолчанию ищется в кэше)
#   PROXY             прокси для загрузки (например http://127.0.0.1:10809)
#   VERSION           версия сборки (по умолчанию git describe --tags)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EV="${ELECTRON_VERSION:-44.9.0}"
CACHE_DIR="${ELECTRON_CACHE:-${HOME}/.cache/electron-win}"
DIST="$ROOT/dist"
FOLDER="MAX-Desktop-win32-x64"
APP_NAME="MAX"
VERSION="${VERSION:-$(git -C "$ROOT" describe --tags --always --dirty 2>/dev/null || echo dev)}"

CURL=(curl -fsSL)
if [ -n "${PROXY:-}" ]; then CURL+=(-x "$PROXY"); fi

mkdir -p "$CACHE_DIR" "$DIST"

# 1. Рантайм Electron для Windows + сверка SHA256 по SHASUMS256.txt релиза.
ZIP="$CACHE_DIR/electron-v${EV}-win32-x64.zip"
if [ -n "${ELECTRON_ZIP:-}" ]; then
  ZIP="$ELECTRON_ZIP"
elif [ ! -f "$ZIP" ]; then
  echo "==> скачиваю Electron ${EV} win32-x64"
  "${CURL[@]}" -o "$ZIP.part" \
    "https://github.com/electron/electron/releases/download/v${EV}/electron-v${EV}-win32-x64.zip"
  mv "$ZIP.part" "$ZIP"
fi
SHASUMS="$CACHE_DIR/SHASUMS256-${EV}.txt"
if [ ! -f "$SHASUMS" ]; then
  "${CURL[@]}" -o "$SHASUMS" \
    "https://github.com/electron/electron/releases/download/v${EV}/SHASUMS256.txt"
fi
expected="$(awk -v f="electron-v${EV}-win32-x64.zip" '$2 == f || $2 == "*"f {print $1}' "$SHASUMS")"
if [ -z "$expected" ]; then
  echo "нет SHA256 для electron-v${EV}-win32-x64.zip в $SHASUMS" >&2
  exit 1
fi
actual="$(sha256sum "$ZIP" | awk '{print $1}')"
if [ "$actual" != "$expected" ]; then
  echo "SHA256 не совпал: $actual != $expected" >&2
  exit 1
fi
echo "==> Electron ${EV} win32-x64: SHA256 ok"

# 2. Разворачиваем рантайм и подкладываем наше приложение.
STAGE="$DIST/$FOLDER"
rm -rf "$STAGE"
mkdir -p "$STAGE"
unzip -q "$ZIP" -d "$STAGE"
rm -f "$STAGE/resources/default_app.asar"
mkdir -p "$STAGE/resources/app"
cp -a "$ROOT/app/." "$STAGE/resources/app/"
mv "$STAGE/electron.exe" "$STAGE/${APP_NAME}.exe"

# 3. Иконка и метаданные exe (необязательно: нужен wine + rcedit).
ICO="$CACHE_DIR/max.ico"
convert "$ROOT/app/assets/icon.png" -define icon:auto-resize=256,128,64,48,32,16 "$ICO"
RCEDIT="${RCEDIT:-$CACHE_DIR/rcedit/bin/rcedit-x64.exe}"
if [ -x "$(command -v wine 2>/dev/null || true)" ] && [ -f "$RCEDIT" ]; then
  echo "==> rcedit: иконка и версия exe"
  WINEDEBUG=-all wine "$RCEDIT" "$STAGE/${APP_NAME}.exe" \
    --set-icon "$ICO" \
    --set-version-string CompanyName "kosmik2001" \
    --set-version-string FileDescription "MAX Desktop" \
    --set-version-string ProductName "MAX Desktop" \
    --set-version-string LegalCopyright "GPL-3.0" \
    --set-file-version "${VERSION#v}" \
    --set-product-version "${VERSION#v}" >/dev/null 2>&1 || \
    echo "    rcedit не отработал — exe останется с иконкой Electron" >&2
else
  echo "==> rcedit/wine нет — иконка exe останется стандартной (в окне и трее своя)"
fi

# 4. Zip для переноса на Windows.
OUT="$DIST/MAX-Desktop-${VERSION}-win32-x64.zip"
rm -f "$OUT"
(cd "$DIST" && zip -qr9 "$OUT" "$FOLDER")
echo "==> готово: $STAGE"
echo "==> архив: $OUT ($(stat -c '%s' "$OUT") байт)"
