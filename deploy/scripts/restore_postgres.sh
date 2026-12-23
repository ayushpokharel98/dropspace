#!/usr/bin/env bash
set -euo pipefail

# Usage: ./deploy/scripts/restore_postgres.sh path/to/dropspace_TIMESTAMP.dump
BACKUP_FILE="${1:?Provide path to .dump backup file}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.prod.yml}"

if [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "Backup file not found: ${BACKUP_FILE}" >&2
  exit 1
fi

echo "WARNING: Restoring will overwrite database objects from ${BACKUP_FILE}."
read -r -p "Type YES to proceed: " CONFIRM
if [[ "${CONFIRM}" != "YES" ]]; then
  echo "Aborted."
  exit 0
fi

docker compose -f "${COMPOSE_FILE}" exec -T db sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < "${BACKUP_FILE}"

echo "Restore completed successfully."
