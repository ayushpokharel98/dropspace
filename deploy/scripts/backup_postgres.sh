#!/usr/bin/env bash
set -euo pipefail

# Usage: ./deploy/scripts/backup_postgres.sh [backup_dir]
BACKUP_DIR="${1:-./backups/postgres}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/dropspace_${TIMESTAMP}.dump"

mkdir -p "${BACKUP_DIR}"
echo "Creating PostgreSQL backup: ${OUT_FILE}"

docker compose -f "${COMPOSE_FILE}" exec -T db sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner' > "${OUT_FILE}"

echo "Backup complete: $(du -h "${OUT_FILE}" | cut -f1)"
