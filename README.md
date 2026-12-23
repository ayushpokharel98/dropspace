# DropSpace

DropSpace is a self-hosted cloud drive application built with **Django REST Framework**, **PostgreSQL**, **Redis**, **Celery**, **RustFS** (S3-compatible object storage), and **React 19 + TypeScript**. It uses a direct-to-object-storage transfer architecture where browsers upload and download files directly against RustFS using short-lived SigV4 presigned URLs issued by Django.

## Key Features

- **Direct-to-RustFS Uploads & Resumption**: Single-part and resumable multipart uploads with browser concurrency control (up to 3 simultaneous files), SigV4 `ContentLength` enforcement, quota reservation accounting, authoritative server-side part validation, and a durable `PendingStorageCleanup` outbox for retryable cleanup.
- **Drive Management**: Nested folders, file and folder rename/move, starred items, recents, trash with 30-day retention and purge, drive search, and HMAC-signed keyset cursor pagination with filter fingerprinting.
- **Public Link Sharing**: Fernet / `MultiFernet`-encrypted share tokens with optional password protection (unlock tokens bound to the full SHA-256 password state), expiration, revocation, root-folder sharing prohibition, trashed-ancestor checks, and Redis-backed rate limiting.
- **User-to-User Sharing**: Authenticated sharing (`Shared With Me` / `Shared By Me`), view-only vs. download permissions, recipient prefix search with email masking, and revocation.
- **Folder ZIP Downloads**: Streaming synchronous ZIP responses up to 50 MiB (guarded by a Redis concurrency semaphore) with automatic fallback to background Celery `ZipExportJob` exports up to 500 MiB.
- **Account Security**: SimpleJWT access tokens paired with HttpOnly rotating/blacklisted refresh cookies signed by an independent `JWT_SIGNING_KEY`, CSRF protection, email verification, confirmed email changes, password reset, case-insensitive unique email/username constraints, and Pillow-validated profile picture uploads.

## Architecture

```mermaid
flowchart LR
    Browser["Browser (React 19 + TS)"] --> Nginx["Nginx / Reverse Proxy"]
    Nginx --> API["Django REST Framework (Gunicorn)"]
    API --> PG["PostgreSQL 18"]
    API --> Redis["Redis 7 (Cache, Throttles, Broker)"]
    Redis --> Celery["Celery Worker & Beat"]
    Celery --> PG
    Celery --> RustFS["RustFS 1.0.5 (S3 Object Storage)"]
    API -- "SigV4 Presigned URLs" --> Browser
    Browser <-- "Direct PUT / GET" --> RustFS
```

## Tech Stack

| Layer | Technology |
|---|---|
| Backend API | Django 6.1, Django REST Framework 3.18, SimpleJWT 5.5, Gunicorn 23 |
| Database | PostgreSQL 18 (`psycopg` 3.3) |
| Cache / Broker | Redis 7 |
| Async Jobs | Celery 5.7, Celery Beat |
| Object Storage | RustFS 1.0.5 (`boto3` 1.44, SigV4) |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Vitest |
| Production Serving | Nginx 1.27, Docker Compose |

## Quick Start (Local Development)

### Prerequisites

- Docker Engine 26+ and Docker Compose v2
- Python 3.12+ (optional, for generating secrets locally)

### Setup

1. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

2. Update `.env` for local development:
   - Set `DJANGO_DEBUG=1`
   - Set `VITE_API_BASE_URL=http://localhost:8000/api`
   - Generate random values for `DJANGO_SECRET_KEY`, `JWT_SIGNING_KEY`, `SHARE_LINK_ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `RUSTFS_ACCESS_KEY`, and `RUSTFS_SECRET_KEY`:

     ```bash
     python3 -c "import secrets; print(secrets.token_urlsafe(50))"
     python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
     ```

3. Start the development stack:

   ```bash
   docker compose up -d --build
   ```

4. Apply database migrations:

   ```bash
   docker compose exec backend python manage.py migrate
   ```

### Local Service URLs

| Service | URL |
|---|---|
| Frontend (Vite) | `http://localhost:5173` |
| Backend API | `http://localhost:8000/api/` |
| Health / Readiness | `http://localhost:8000/api/health/` & `http://localhost:8000/api/ready/` |
| RustFS S3 Endpoint | `http://localhost:9000` |
| RustFS Admin Console | `http://localhost:9001` |

## Production Deployment

DropSpace ships with a separate hardened production Compose stack ([docker-compose.prod.yml](docker-compose.prod.yml)) using Gunicorn, Nginx, private PostgreSQL and Redis networking, a private RustFS console, resource limits, health checks, and backup scripts.

Before deploying:
- Generate fresh, unique secrets (never reuse development or previously committed keys).
- Terminate TLS for both the application domain and the public RustFS S3 endpoint using [deploy/nginx/dropspace-ssl.conf.template](deploy/nginx/dropspace-ssl.conf.template).
- Run strictly **one** `celery_beat` replica.

See [docs/PRODUCTION_DEPLOYMENT.md](docs/PRODUCTION_DEPLOYMENT.md) for the full setup, key-rotation (`MultiFernet`), backup/restore, monitoring, and rollback procedures.

## Testing & Load Benchmarking

### Backend

```bash
docker compose exec backend python manage.py test --noinput
docker compose exec backend python manage.py makemigrations --check --dry-run
docker compose exec backend python manage.py check --deploy
```

### Frontend

```bash
cd frontend
npm run lint
npm test
npm run build
```

### Load Testing

Benchmarking runs against an isolated stack ([docker-compose.loadtest.yml](docker-compose.loadtest.yml)) so development and production volumes are never touched:

- PowerShell runner: `.\loadtests\run_benchmarks.ps1`
- Companion k6 script: [loadtests/k6_mixed_workload.js](loadtests/k6_mixed_workload.js)

See [docs/SCALABILITY_REPORT.md](docs/SCALABILITY_REPORT.md) for measured results, throughput, latency percentiles, and bottleneck analysis.

## Project Structure

```text
dropspace/
├── backend/                # Django project (api, users, drive apps, migrations, tests)
├── frontend/               # React 19 + TypeScript + Vite SPA and Vitest suite
├── deploy/                 # Production Nginx configs and backup/restore scripts
├── docs/                   # Audit, deployment, and scalability documentation
├── loadtests/              # Isolated seed data, Python driver, and k6 scripts
├── .github/workflows/      # CI checks (backend tests, frontend lint/test/build)
├── docker-compose.yml      # Local development stack
├── docker-compose.prod.yml # Production deployment stack
├── docker-compose.loadtest.yml # Isolated load-testing stack
└── .env.example            # Documented environment variables (safe placeholders)
```

## Documentation

- [Production Deployment Guide](docs/PRODUCTION_DEPLOYMENT.md) — Environment configuration, secret generation & rotation, HTTPS, backups, and rollback.
- [Production Readiness Audit](docs/PRODUCTION_READINESS_AUDIT.md) — Security findings, functional/upload fixes, dependency audit, and remaining manual items.
- [Scalability & Concurrency Report](docs/SCALABILITY_REPORT.md) — Measured 10–500 VU mixed workload benchmarks, direct RustFS throughput, and scaling recommendations.
