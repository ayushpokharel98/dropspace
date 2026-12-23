# DropSpace Production Deployment Guide

This guide covers deploying DropSpace using the hardened production stack ([docker-compose.prod.yml](../docker-compose.prod.yml)) with Gunicorn, Nginx, PostgreSQL 18, Redis 7, Celery worker/beat, and RustFS 1.0.5 while preserving the direct-to-object-storage upload/download architecture.

## 1. Prerequisites

- Linux server (Ubuntu 22.04/24.04 or Debian 12+) with Docker Engine 26+ and Docker Compose v2.
- Domain names with DNS pointing to your server:
  - App & API: `https://drive.example.com`
  - Public S3 / RustFS endpoint (presigned browser uploads/downloads): `https://s3.example.com`
- TLS certificates (e.g., Let's Encrypt via Certbot or reverse proxy / load balancer).

## 2. Generate Fresh Secrets (Mandatory)

> [!CAUTION]
> The previously committed Django `SECRET_KEY` (`django-insecure-4sq7-g8gn6@...`) MUST be treated as permanently compromised. `backend/api/settings.py` actively refuses to start in production (`DJANGO_DEBUG=0`) if that key, a weak key (<32 chars), or a `dev-only*` key is configured.

Generate independent secrets before deploying:

```bash
# 1. Django SECRET_KEY
python3 -c "import secrets; print(secrets.token_urlsafe(50))"

# 2. Independent JWT_SIGNING_KEY (must differ from DJANGO_SECRET_KEY)
python3 -c "import secrets; print(secrets.token_urlsafe(50))"

# 3. Share-link Fernet encryption key
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"

# 4. PostgreSQL password, Redis password, and RustFS access/secret keys
python3 -c "import secrets; print(secrets.token_urlsafe(32))"
```

## 3. Environment Configuration

Copy `.env.example` to `.env` on the server (never commit `.env`) and populate all values:

- `DJANGO_DEBUG=0`
- `DJANGO_SECRET_KEY`, `JWT_SIGNING_KEY`, `SHARE_LINK_ENCRYPTION_KEY`
- `DJANGO_ALLOWED_HOSTS=drive.example.com`
- `CORS_ALLOWED_ORIGINS=https://drive.example.com`
- `CSRF_TRUSTED_ORIGINS=https://drive.example.com`
- `FRONTEND_URL=https://drive.example.com`
- `VITE_API_BASE_URL=/api` (baked into the React bundle at build time)
- `AWS_S3_PUBLIC_ENDPOINT_URL=https://s3.example.com`
- `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`
- `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`, `AWS_STORAGE_BUCKET_NAME`
- `RUSTFS_CONSOLE_ENABLE=false` (never expose port `9001` publicly)
- `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USE_TLS`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL`

Lock down permissions:

```bash
chmod 600 .env
```

## 4. Key Rotation Procedures

### A. Rotating Django `SECRET_KEY` (Compromised Key Remediation)

1. Generate a new `DJANGO_SECRET_KEY`.
2. **If rotating away from the compromised key**, do NOT add it to `DJANGO_SECRET_KEY_FALLBACKS`. All existing Django sessions, CSRF tokens, signed pagination cursors, and public-share unlock tokens will immediately invalidate (users simply re-authenticate / re-unlock).
3. For routine non-compromise rotations, set `DJANGO_SECRET_KEY=<NEW>` and `DJANGO_SECRET_KEY_FALLBACKS=<OLD>` for one release window, then remove `<OLD>`.

### B. Rotating `JWT_SIGNING_KEY`

1. Replace `JWT_SIGNING_KEY` with a new independent random secret.
2. Restart `backend` and `celery`. All previously issued access and refresh JWTs become invalid immediately; users sign in again.

### C. Zero-Downtime `SHARE_LINK_ENCRYPTION_KEY` Rotation (MultiFernet)

Existing public share links remain decryptable and copyable throughout rotation:

1. Generate a new Fernet key (`<NEW_KEY>`).
2. Set `SHARE_LINK_ENCRYPTION_KEY=<NEW_KEY>,<OLD_KEY>` (newest first).
3. Restart `backend` and `celery`.
4. Verify with dry-run, then rotate stored records:
   ```bash
   docker compose -f docker-compose.prod.yml exec backend python manage.py rotate_share_link_keys --dry-run
   docker compose -f docker-compose.prod.yml exec backend python manage.py rotate_share_link_keys
   ```
5. Once zero failures are reported, remove `<OLD_KEY>` so `SHARE_LINK_ENCRYPTION_KEY=<NEW_KEY>` and restart.

## 5. Build, Migrate & Start

```bash
# Build production images
docker compose -f docker-compose.prod.yml build

# Start core services
docker compose -f docker-compose.prod.yml up -d db redis rustfs

# Run database migrations and collect static files
docker compose -f docker-compose.prod.yml run --rm backend python manage.py migrate --noinput
docker compose -f docker-compose.prod.yml run --rm backend python manage.py collectstatic --noinput

# Run Django production security check
docker compose -f docker-compose.prod.yml run --rm backend python manage.py check --deploy

# Start backend, workers, beat, and Nginx frontend
docker compose -f docker-compose.prod.yml up -d
```

## 6. HTTPS & Reverse Proxy

1. Use [deploy/nginx/dropspace-ssl.conf.template](../deploy/nginx/dropspace-ssl.conf.template) with your domain and Let's Encrypt certificate paths.
2. Terminate TLS for your public RustFS endpoint (`https://s3.example.com`) proxying to `127.0.0.1:9000` (with `client_max_body_size 0;` and `proxy_request_buffering off;` so multipart chunks stream directly to RustFS without buffering).
3. Keep PostgreSQL (`5432`), Redis (`6379`), and RustFS admin console (`9001`) strictly private inside `backend_net` (or bound to `127.0.0.1` for SSH-tunneled admin access).

## 7. Health Checks & Monitoring

- **Liveness**: `GET /api/health/` -> `200 {"status": "ok"}`
- **Readiness**: `GET /api/ready/` -> `200 {"status": "ready", "checks": {"database": "ok", "redis": "ok"}}` (`503` if Postgres or Redis fails).
- **Structured logs**: All Django/Gunicorn/Celery logs emit structured key-value lines to stdout for ingestion by Loki, CloudWatch, or journald.
- **Background cleanup visibility**:
  - Periodically inspect `PendingStorageCleanup` rows where `status = 'failed'` (in Django Admin or SQL).
  - Run orphan reconciliation dry-run weekly:
    ```bash
    docker compose -f docker-compose.prod.yml exec backend python manage.py reconcile_storage_orphans
    ```
    Pass `--delete` to enqueue stale orphans into `PendingStorageCleanup`.

## 8. Backup & Recovery

- **PostgreSQL backup**: `./deploy/scripts/backup_postgres.sh ./backups/postgres` (schedule daily via cron; copy offsite).
- **PostgreSQL restore**: `./deploy/scripts/restore_postgres.sh ./backups/postgres/dropspace_<TIMESTAMP>.dump`
- **RustFS backup**: `./deploy/scripts/backup_rustfs.sh ./backups/rustfs` (for active high-write production, prefer continuous S3-compatible replication via `rclone sync` to offsite object storage).
- Always test restores periodically against a disposable database and bucket.

## 9. Presigned URL Expiry & Revocation Trade-Off

Because browsers fetch files directly from RustFS via SigV4 presigned URLs, **an already-issued presigned URL remains usable until it expires**, even if the owner revokes the share link or user share immediately afterward. DropSpace minimizes this window via configurable short TTLs:

| URL Type | Env Variable | Default TTL |
|---|---|---|
| Share preview URL | `DRIVE_PRESIGNED_PREVIEW_EXPIRY` | `180s` (3 min) |
| Share file download URL | `DRIVE_PRESIGNED_SHARE_DOWNLOAD_EXPIRY` | `300s` (5 min) |
| Owner file download URL | `DRIVE_PRESIGNED_OWNER_DOWNLOAD_EXPIRY` | `600s` (10 min) |

## 10. Scaling & Rollback

- **Horizontal scaling**: Multiple `backend` replicas and `celery` worker replicas safely share PostgreSQL and Redis (`skip_locked=True` protects cleanup workers from duplicate execution; Redis backs rate limits, cache, and sync ZIP semaphores).
- **Single Beat invariant**: Run **exactly one** `celery_beat` replica.
- **Rollback**:
  ```bash
  git checkout <previous-release-tag>
  docker compose -f docker-compose.prod.yml build
  docker compose -f docker-compose.prod.yml up -d
  ```
  If a release introduced incompatible migrations, restore the pre-deploy PostgreSQL dump taken before upgrading.
