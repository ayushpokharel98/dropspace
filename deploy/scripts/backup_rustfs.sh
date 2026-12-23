#!/usr/bin/env bash
set -euo pipefail

# Usage: ./deploy/scripts/backup_rustfs.sh [backup_dir]
BACKUP_DIR="${1:-./backups/rustfs}"
VOLUME_NAME="${RUSTFS_VOLUME_NAME:-dropspace_rustfs_data}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/rustfs_${TIMESTAMP}.tar.gz"

mkdir -p "${BACKUP_DIR}"
echo "Archiving RustFS volume '${VOLUME_NAME}' to ${OUT_FILE}"

# NOTE: For point-in-time consistency on high-write production deployments,
# pause writes or use S3-compatible bucket replication (e.g. rclone sync) instead.
docker run --rm \
  -v "${VOLUME_NAME}:/data:ro" \
  -v "$(cd "${BACKUP_DIR}" && pwd):/backup" \
  alpine:3.20 \
  tar -czf "/backup/$(basename "${OUT_FILE}")" -C /data .

echo "RustFS archive complete: $(du -h "${OUT_FILE}" | cut -f1)"
