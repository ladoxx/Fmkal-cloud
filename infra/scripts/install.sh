#!/usr/bin/env bash
# ==============================================================================
# FMKAL Cloud & FMKAL Cinema — Tek Seferde Otomatik Kurulum Betiği (Ubuntu/Linux)
# ==============================================================================
# Ne yapar?
#   1. Docker & Docker Compose v2 kontrolü yapar.
#   2. `.env` yoksa `.env.example` dosyasından kopyalar ve tüm gizli anahtarları
#      (PostgreSQL, Redis, JWT, Session, AES Encryption, OnlyOffice JWT)
#      `openssl rand -hex` ile otomatik olarak üretir.
#   3. Harici SSD / depolama dizini ve `.fmkal-mount` (Mount Guard) işaretçisini
#      hazırlar.
#   4. Tek komutla PostgreSQL + Redis + ClamAV + OnlyOffice + API + Web + Nginx
#      servislerini kurar ve başlatır.
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

echo "==> [1/4] Gereksinimler kontrol ediliyor..."
for cmd in docker openssl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "HATA: '$cmd' kurulu değil. Lütfen önce '$cmd' paketini kurun." >&2
    exit 1
  fi
done

if ! docker compose version >/dev/null 2>&1; then
  echo "HATA: 'docker compose' (v2) bulunamadı." >&2
  exit 1
fi

echo "==> [2/4] Ortam değişkenleri (.env) hazırlanıyor..."
if [ ! -f ".env" ]; then
  cp .env.example .env

  PG_PASS="$(openssl rand -hex 24)"
  REDIS_PASS="$(openssl rand -hex 24)"
  JWT_ACCESS="$(openssl rand -hex 64)"
  JWT_REFRESH="$(openssl rand -hex 64)"
  SESS_SECRET="$(openssl rand -hex 64)"
  ENC_KEY="$(openssl rand -hex 32)"
  OO_SECRET="$(openssl rand -hex 32)"

  sed -i "s|CHANGE_ME_STRONG_POSTGRES_PASSWORD|${PG_PASS}|g" .env
  sed -i "s|CHANGE_ME_STRONG_REDIS_PASSWORD|${REDIS_PASS}|g" .env
  sed -i "s|CHANGE_ME_64_CHAR_HEX_ACCESS_SECRET|${JWT_ACCESS}|g" .env
  sed -i "s|CHANGE_ME_64_CHAR_HEX_REFRESH_SECRET|${JWT_REFRESH}|g" .env
  sed -i "s|CHANGE_ME_64_CHAR_HEX_SESSION_SECRET|${SESS_SECRET}|g" .env
  sed -i "s|CHANGE_ME_64_CHAR_HEX_ENCRYPTION_KEY|${ENC_KEY}|g" .env
  sed -i "s|CHANGE_ME_ONLYOFFICE_JWT_SECRET|${OO_SECRET}|g" .env

  chmod 600 .env
  echo "    .env oluşturuldu ve tüm gizli anahtarlar (ClamAV + OnlyOffice dahil) otomatik üretildi."
else
  echo "    Mevcut .env korundu."
fi

echo "==> [3/4] Depolama yolu ve Mount Guard (.fmkal-mount) kontrol ediliyor..."
STORAGE_PATH="$(grep -E '^FMKAL_EXTERNAL_STORAGE_PATH=' .env | cut -d '=' -f2- | tr -d '\r')"
STORAGE_PATH="${STORAGE_PATH:-./storage/main}"
mkdir -p "$STORAGE_PATH"
if [ ! -f "${STORAGE_PATH}/.fmkal-mount" ]; then
  touch "${STORAGE_PATH}/.fmkal-mount"
fi
if [ "$(id -u)" -eq 0 ]; then
  chown -R 1001:1001 "$STORAGE_PATH"
elif command -v sudo >/dev/null 2>&1; then
  sudo chown -R 1001:1001 "$STORAGE_PATH" || true
fi
echo "    Depolama hazır: ${STORAGE_PATH}"

echo "==> [4/4] Tüm FMKAL servisleri (PostgreSQL, Redis, ClamAV, OnlyOffice, API, Web, Nginx) başlatılıyor..."
docker compose up -d --build

echo ""
echo "=============================================================================="
echo "FMKAL Cloud kurulumu başlatıldı!"
echo "  - Durum kontrolü : docker compose ps"
echo "  - Setup Token    : docker logs fmkal-api | grep -i SETUP_TOKEN"
echo "  - Not: ClamAV veritabanı ve OnlyOffice ilk açılışta 1-2 dakika içinde Online olur."
echo "=============================================================================="
