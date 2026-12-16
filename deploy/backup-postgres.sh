#!/usr/bin/env bash
# Ежедневный бэкап PostgreSQL из Docker-контейнера (хранит последние 14 дней).
# Пример cron (03:30 каждый день):
#   30 3 * * * /home/$USER/hlopushka/deploy/backup-postgres.sh >> /var/log/hlopushka-backup.log 2>&1

set -euo pipefail
umask 077

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p -m 700 "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

if [ -f "$APP_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$APP_DIR/.env"
  set +a
fi

DB_USER="${POSTGRES_USER:-hlopushka}"
DB_NAME="${POSTGRES_DB:-hlopushka}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$BACKUP_DIR/hlopushka-${TIMESTAMP}.sql.gz"

docker compose -f "$APP_DIR/docker-compose.prod.yml" exec -T postgres \
  pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --no-acl | gzip -9 > "$OUT_FILE"

find "$BACKUP_DIR" -name 'hlopushka-*.sql.gz' -type f -mtime "+$RETENTION_DAYS" -delete
echo "[$(date -u +%FT%TZ)] Backup saved: $OUT_FILE"
