#!/usr/bin/env bash
# ==============================================================================
# FMKAL Cloud — PostgreSQL Otomatik Yedekleme Betiği (Mount Guard Korumalı)
# ==============================================================================
# Kullanım:
#   chmod +x infra/scripts/backup-postgres.sh
#   ./infra/scripts/backup-postgres.sh
#
# Cron örneği (her gün 03:30):
#   30 3 * * * /opt/fmkal-cloud/infra/scripts/backup-postgres.sh >> /var/log/fmkal-backup.log 2>&1
# ==============================================================================

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

# Proje .env dosyasını (varsa) güvenli şekilde yükle
if [[ -f "${PROJECT_ROOT}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${PROJECT_ROOT}/.env"
  set +a
fi

CONTAINER_NAME="${FMKAL_POSTGRES_CONTAINER:-fmkal-postgres}"
POSTGRES_USER="${POSTGRES_USER:-fmkal}"
POSTGRES_DB="${POSTGRES_DB:-fmkal_cloud}"
EXTERNAL_STORAGE_PATH="${FMKAL_EXTERNAL_STORAGE_PATH:-/mnt/fmkal-storage}"
MOUNT_MARKER="${EXTERNAL_STORAGE_PATH}/.fmkal-mount"
BACKUP_DIR="${EXTERNAL_STORAGE_PATH}/.backups"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

TIMESTAMP="$(date -u +"%Y%m%d-%H%M%S")"
BACKUP_FILE="${BACKUP_DIR}/fmkal-postgres-${TIMESTAMP}.sql.gz"
TMP_FILE="${BACKUP_FILE}.tmp"

log() {
  printf '[%s] [fmkal-backup] %s\n' "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$*"
}

cleanup() {
  if [[ -f "${TMP_FILE}" ]]; then
    rm -f "${TMP_FILE}"
  fi
}
trap cleanup EXIT

# 1. Mount Guard doğrulaması — harici SSD bağlı değilse ana diske ASLA yazma
if [[ ! -d "${EXTERNAL_STORAGE_PATH}" ]] || [[ ! -f "${MOUNT_MARKER}" ]]; then
  log "HATA: Mount Guard basarisiz! '${MOUNT_MARKER}' bulunamadi. Harici SSD bagli degil; yedekleme durduruldu."
  exit 1
fi

# 2. Docker PostgreSQL konteyneri çalışıyor mu kontrol et
if ! docker ps --format '{{.Names}}' | grep -Fxq "${CONTAINER_NAME}"; then
  log "HATA: '${CONTAINER_NAME}' konteyneri calismiyor."
  exit 1
fi

# 3. Yedek dizinini hazırla
mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

# 4. pg_dump ile sıkıştırılmış yedek al (atomik yazma)
log "Yedekleme baslatiliyor: db=${POSTGRES_DB}, hedef=${BACKUP_FILE}"
docker exec "${CONTAINER_NAME}" \
  pg_dump -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
    --clean --if-exists --no-owner --no-privileges \
  | gzip -9 > "${TMP_FILE}"

# 5. Gzip bütünlük doğrulaması
if ! gzip -t "${TMP_FILE}"; then
  log "HATA: Olusturulan yedek arsivi bozuk gorunuyor."
  exit 1
fi

mv "${TMP_FILE}" "${BACKUP_FILE}"
chmod 600 "${BACKUP_FILE}"
BACKUP_SIZE="$(du -h "${BACKUP_FILE}" | awk '{print $1}')"
log "Yedekleme tamamlandi: ${BACKUP_FILE} (${BACKUP_SIZE})"

# 6. 14 günden eski yedekleri temizle
DELETED_COUNT="$(find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'fmkal-postgres-*.sql.gz' -mtime "+${RETENTION_DAYS}" -print -delete | wc -l | tr -d ' ')"
log "Temizlik tamamlandi: ${RETENTION_DAYS} gunden eski ${DELETED_COUNT} yedek silindi."
