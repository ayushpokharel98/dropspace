# DropSpace Production Readiness Audit

**Repository**: `ayushpokharel98/dropspace`  
**Branch**: `hardening/production-readiness`  
**Audit Date**: 2026-12-23  

## 1. Executive Summary

DropSpace is a cloud-drive application built on **Django REST Framework**, **PostgreSQL 18**, **Redis 7**, **Celery / Celery Beat**, **RustFS 1.0.5** (S3-compatible object storage), and **React 19 / TypeScript / Vite**. The intentional direct-to-object-storage upload/download architecture (`React -> Django authorization -> SigV4 presigned URL -> RustFS`) was preserved.

All critical security flaws, upload/quota race conditions, sharing vulnerabilities, serializer/view mismatches, frontend auth/lifecycle bugs, and production deployment gaps identified during the audit were implemented and verified with automated tests and an isolated production Docker stack. Remaining manual items—most notably **upgrading Django from `6.1.3` to `6.1.4`** and **rotating all production secrets**—are listed in Section 7.

---

## 2. Architecture Assessment

| Layer | Technology | Assessment |
|---|---|---|
| API Backend | Django 6.1.3 + DRF 3.18.3 + Gunicorn 23.0.0 | Clean app separation (`api`, `users`, `drive`). Production settings, structured logging, health/readiness probes, and fail-safe secret validation added. |
| Auth | SimpleJWT 5.5.1 (HttpOnly refresh cookie + rotation + blacklist) + CSRF | Hardened with independent `JWT_SIGNING_KEY`, proper login/register/refresh/confirm throttles, CI uniqueness, and uniform error responses. |
| Database | PostgreSQL 18 (`psycopg` 3.3.9) | Keyset cursor pagination, CI unique constraints, composite query indexes, `CONN_MAX_AGE=60` + health checks, `select_for_update` safety fixes. |
| Storage | RustFS 1.0.5 (`boto3` 1.44.1, SigV4) | Direct browser upload/download preserved. Live-verified `ContentLength` enforcement on presigned single `put_object` and multipart `upload_part` URLs. |
| Async / Queue | Redis 7 + Celery 5.7.0 + Beat | `ACKS_LATE`, `REJECT_ON_WORKER_LOST`, `PREFETCH_MULTIPLIER=1`, exponential backoff retries, durable `PendingStorageCleanup` outbox, async `ZipExportJob`. |
| Frontend | React 19 + TypeScript + Vite + Tailwind + Nginx 1.27 | ESLint clean (0 errors/warnings), Vitest suite added (13/13 passing), multi-stage static Nginx production build. |

---

## 3. Security Findings & Remediations

| Severity | Finding | Remediation |
|---|---|---|
| **Critical** | Hardcoded Django `SECRET_KEY` committed in `backend/api/settings.py`; `DJANGO_SECRET_KEY` and `DJANGO_DEBUG` ignored | Removed hardcoded secret; `backend/api/settings.py` now reads env vars, fails closed in prod if `DJANGO_SECRET_KEY` is missing, `<32` chars, `dev-only*`, or matches the compromised key (`COMPROMISED_SECRET_KEY`). Added `SECRET_KEY_FALLBACKS`. |
| **Critical** | JWT tokens signed using the compromised Django `SECRET_KEY` | Added mandatory independent `JWT_SIGNING_KEY` in production (`SIMPLE_JWT["SIGNING_KEY"]`). |
| **High** | `UserProfileUpdateSerializer` allowed writable `email`, bypassing email-change verification | Set `email` strictly `read_only=True` in `UserProfileUpdateSerializer`; stripped `email` on frontend `updateCurrentUser`. |
| **High** | `EmailService.send_password_reset_email` printed raw reset token `context` to stdout | Removed `print("Function called")` and `print(context)` in [email_service.py](../backend/users/services/email_service.py). |
| **High** | Public share unlock token bound only to `password[:16]` prefix | Replaced with full SHA-256 digest of `f"{pk}:{password}"` verified via `hmac.compare_digest` in [services.py](../backend/drive/services.py). Password changes immediately invalidate issued unlock tokens. |
| **High** | Public share endpoints accepted `?unlock_token=` query param (leakable in logs/referrers) and lacked Redis throttling | Switched `_extract_unlock_token` to header-only (`X-Share-Unlock-Token`). Added Redis-backed `PublicShareVerifyIPThrottle`, `PublicShareVerifyTokenThrottle`, `PublicShareReadThrottle`, `PublicShareDownloadThrottle`, `PublicShareZipThrottle`, `OwnerPublicLinkThrottle`, `DriveSearchThrottle`. |
| **High** | Public sharing did not enforce root `My Drive` restriction or trashed-ancestor check | Blocked sharing root `My Drive` folders and enforced O(depth) trashed-ancestor checks on public share access, download, and ZIP export. |
| **High** | `backend/users/throttles.py`: `EmailChangeThrottle` inherited `AnonRateThrottle` instead of `UserRateThrottle` | Changed to `UserRateThrottle`; added `LoginThrottle`, `RegisterThrottle`, `RefreshThrottle`, `ActionTokenConfirmThrottle`, `ProfilePictureThrottle`. |
| **Medium** | Unauthenticated `/api/drive/` views relied on per-view permissions only | Set `DEFAULT_PERMISSION_CLASSES=["rest_framework.permissions.IsAuthenticated"]`; JSON-only renderer in production. |
| **Medium** | Unsigned cursor pagination tokens without filter fingerprinting or length cap | Added `MAX_CURSOR_LENGTH=2048`, HMAC signing via `django.core.signing.Signer(salt="dropspace-cursor-v1")`, and `context_key` filter-fingerprint validation in [pagination.py](../backend/drive/pagination.py). |
| **Medium** | Share user search exposed full emails for partial matches | Added email masking in `ShareUserSearchResultSerializer` (unmasked only on exact email match or existing active share). |
| **Medium** | Profile picture validation trusted content-type header alone | Added Pillow decoded image format verification in `ProfilePictureUploadSerializer`. |
| **Medium** | Long presigned URL TTLs widened post-revocation access window | Tightened defaults to `180s` (preview), `300s` (share download), `600s` (owner download). Documented trade-off in [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md). |
| **Medium** | Share-link Fernet key rotation not supported | Kept `MultiFernet` compatibility and added `manage.py rotate_share_link_keys` (`--dry-run`, `--batch-size`). |
| **Medium** | `drive/models.py`: `ShareLink` lacked DB constraint preventing both/neither target FKs | Added `sharelink_exactly_one_target` `CheckConstraint` and supporting indexes in migration `drive/0006`. |
| **Medium** | Case-insensitive duplicate email/username race conditions | Added `unique_customuser_email_ci` and `unique_customuser_username_ci` constraints in migration `users/0005`; normalized email/username in `CustomUser.save()` and serializers. |
| **Low** | Hardcoded localhost CORS origins in `ensure_bucket_ready` | Removed hardcoded origins in [storage.py](../backend/api/storage.py). |
| **Low** | `backend/celerybeat-schedule*` runtime SQLite files tracked in Git | Untracked via `git rm --cached` (kept on disk) and added to `.gitignore` and `backend/.gitignore`. |

---

## 4. Functional Bugs & Upload Reliability Fixes

### Backend
- **`EmailChangeRequestView` `KeyError`**: Fixed `serializer.validated_data["new_email"]` -> `serializer.validated_data["email"]` and added regression test in [users/tests.py](../backend/users/tests.py).
- **Registration & account routes**: Wired `POST /api/users/register/` with CSRF + `RegisterThrottle`; restricted `UserDetailView` to `GET/PATCH/HEAD/OPTIONS`; `LoginView` catches `AuthenticationFailed` to return `401` (not `403`); `LogoutView` clears authentication classes so expired access tokens still log out cleanly; `RefreshView` clears cookie on invalid token; `ProfilePictureView` returns uniform `404` and enqueues durable cleanup on replace/error.
- **Upload quota-exceeded rollback bug (`DriveUploadService.complete_upload`)**: Previously mutated status to `ABORTED` and registered `on_commit` cleanup inside `transaction.atomic()` before raising `ValidationError`, rolling back both. Refactored to commit `ABORTED` + `PendingStorageCleanup` and raise `ValidationError` *outside* the atomic block.
- **Concurrent completion & cancellation races**: Added `FileObject.Status.FINALIZING` with `409 Conflict` guards, moved all RustFS network calls outside DB locks, added safe orphan abort if DB insert fails after RustFS session creation, and enforced `abort_upload` state guards.
- **Multipart completion validation**: Authoritatively validates uploaded parts via RustFS `list_uploaded_parts` (count, uniqueness, sizes, ETags) instead of trusting client payloads.
- **Presigned size enforcement**: Added SigV4 `ContentLength` signing to `generate_upload_url` and `generate_part_upload_url`. **Live-verified on RustFS 1.0.5** (ephemeral container): matching size returned HTTP `200`; mismatched size returned HTTP `403 SignatureDoesNotMatch` for both single `PUT` and multipart `upload_part`.
- **Durable storage cleanup outbox**: Created `PendingStorageCleanup` model and `process_pending_storage_cleanups_task` using `select_for_update(skip_locked=True)` with exponential backoff (up to `max_attempts=10`). Converted `cleanup_stale_uploads_task`, `purge_expired_trash_task`, and `cleanup_expired_action_tokens_task` to bounded batches (`DRIVE_CLEANUP_BATCH_SIZE=200`). Added `manage.py reconcile_storage_orphans`.
- **Streaming & async ZIP exports**: Replaced synchronous buffered ZIP generation (previously up to 500 MiB in-request) with true streaming (`_UnseekableStreamBuffer`) capped at `50 MiB` (`DRIVE_SYNC_ZIP_MAX_BYTES`) guarded by a Redis concurrency semaphore (`4` slots -> `503 Retry-After: 5`), plus async `ZipExportJob` endpoints (`POST/GET .../download/zip/[<job_id>/]`). Fixed PostgreSQL `NotSupportedError` in `generate_zip_export_task` using `select_for_update(of=("self",))`.

### Frontend
- **`ResetPassword.tsx`**: Read `#token=` synchronously inside `useState` initializer (fixed premature redirect before `useEffect`), cleared URL hash via `window.history.replaceState`.
- **`VerifyEmail.tsx`, `ConfirmEmailChange.tsx`, `App.tsx`**: Moved `/verify-email` outside `ProtectedLayout` (works logged out / on another device); added public `/confirm-email-change` route.
- **`Signup.tsx`**: Wired to `registerUser` with server field-error mapping, removed dead `/terms`/`/privacy` links, switched `watch` to `useWatch`.
- **`Profile.tsx`**: Made current email read-only and added dedicated "Change email address" form; fixed impure `Date.now()` in `useState`.
- **`AuthContext.tsx` & `api.ts`**: Subscribed to session-expired events, broadcast `LOGOUT`/`EMAIL_CHANGED`, added CSRF headers to `apiFetch`, cleared `dropspace_mp_v1:` resume keys on logout.
- **`UploadContext.tsx` & `uploadManager.ts`**: Enforced `MAX_CONCURRENT_FILE_UPLOADS = 3`, guarded quota fetch with `user?.is_verified`, retried once on `409 Conflict` during `completeUpload`.
- **`PublicSharedItem.tsx` & `SharedWithMeDetail.tsx`**: Added async ZIP job fallback on HTTP `413` with bounded polling (`150` attempts).
- **Hygiene**: Fixed all ESLint errors/warnings across `Home`, `MyFiles`, `Recents`, `Starred`, `Trash`, `DriveModals`, `useIsMobile`, `ThemeContext`, `ToastContext`, and disabled unimplemented buttons in `SocialAuthButtons.tsx`. Fixed UTF-8 mojibake.

---

## 5. Database & Performance Findings

- **Single-query quota calculation**: `get_storage_usage` computes `used`, `pending`, and `available_bytes = max(0, quota - used - pending)` in one aggregate query.
- **Bulk token blacklisting**: Replaced N+1 `BlacklistedToken.get_or_create` loop with `bulk_create(..., ignore_conflicts=True)` in [action_token_service.py](../backend/users/services/action_token_service.py).
- **O(depth) ancestor walk**: Replaced repeated queries during share/trash ancestor verification.
- **New indexes** (`drive/0006` and `users/0005`):
  - `drive_file_list_keyset_idx`, `drive_file_quota_idx`, `drive_file_trash_keyset_idx`
  - `drive_folder_list_keyset_idx`, `drive_folder_trash_keyset_idx`
  - `sharelink_owner_created_idx`, `sharelink_folder_active_idx`, `sharelink_file_active_idx`, `sharelink_expires_idx`
  - `storage_cleanup_due_idx`, `storage_cleanup_key_idx`, `zip_export_status_exp_idx`
  - `user_username_lower_pat_idx`, `user_fname_lower_pat_idx`, `user_lname_lower_pat_idx` (`Collate(Lower(...), "C")`)
- **Pattern index compatibility fix**: Django's `istartswith` emits `UPPER(col) LIKE UPPER(...)`, which misses `Collate(Lower(col), "C")` indexes. Updated `search_users_for_sharing` to query `Collate(Lower(col), "C")` `__startswith`.
- **Optional follow-up index**: `users/0005` has `unique_customuser_email_ci` on `Lower("email")` but not a `Collate(Lower("email"), "C")` pattern index; add one if user base grows beyond ~10k–50k users (see [SCALABILITY_REPORT.md](./SCALABILITY_REPORT.md)).
- **Search & recent pagination**: Switched `RecentsListView` and `SearchDriveView` to cursor pagination with a 200-character query cap.
- **Connection reuse**: `DB_CONN_MAX_AGE=60` with `CONN_HEALTH_CHECKS=True`.

---

## 6. Dependency Security Audit

### Backend (`pip-audit --no-deps --disable-pip` in `python:3.12-slim`)
Found **8 known vulnerabilities across 2 packages** (not auto-upgraded in this branch to avoid unrequested breaking upgrades):

| Package | Installed | Advisory Count | CVEs | Fixed In |
|---|---|---|---|---|
| `Django` | `6.1.3` | 7 | `CVE-2026-132092`, `CVE-2026-132809`, `CVE-2026-115868`, `CVE-2026-127929`, `CVE-2026-124827`, `CVE-2026-119642`, `CVE-2026-125673` | `5.2.20`, `6.0.11`, **`6.1.4`** |
| `pillow` | `13.0.0` | 1 | `CVE-2026-137940` | None listed yet |

*(Note: `git diff --stat` also flagged `backend/requirements.txt` as binary—verify it uses UTF-8 encoding without BOM/UTF-16 when upgrading Django.)*

### Frontend (`npm audit`)
Found **10 vulnerabilities** (1 critical: `cross-spawn`, 9 moderate: `minimatch`), **all strictly in ESLint `devDependencies`**. **0 runtime `dependencies` advisories.**

---

## 7. Deployment, CI & Remaining Manual Items

### Implemented Infrastructure
- Multi-stage [backend/Dockerfile](../backend/Dockerfile) (`dev` + non-root Gunicorn `4w x 4t` `prod`).
- Multi-stage [frontend/Dockerfile](../frontend/Dockerfile) (`dev` + `nginx:1.27-alpine` `prod`).
- Hardened [docker-compose.prod.yml](../docker-compose.prod.yml) (internal-only Postgres & Redis with `--requirepass`, private RustFS console, resource limits, healthchecks, restart policies, `celerybeat_data` volume).
- [deploy/nginx/nginx.conf](../deploy/nginx/nginx.conf) & [deploy/nginx/dropspace-ssl.conf.template](../deploy/nginx/dropspace-ssl.conf.template).
- Backup/restore scripts in `deploy/scripts/` (`backup_postgres.sh`, `restore_postgres.sh`, `backup_rustfs.sh`).
- CI workflow [ci.yml](../.github/workflows/ci.yml) and deployment guide [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md).
- Isolated production stack (`dropspace_prod_verify`) built and verified end-to-end (migrations, `collectstatic` 157 files, `/api/health/`, `/api/ready/`, SPA `/`), then torn down cleanly with `down -v`.

### Remaining Manual Action Items
1. **Upgrade `Django` from `6.1.3` to `6.1.4`** in `backend/requirements.txt` and re-run the test suite to resolve all 7 CVEs. Re-save `backend/requirements.txt` as clean UTF-8 if needed.
2. **Monitor `pillow` `CVE-2026-137940`** and upgrade as soon as a patched release is published.
3. **Regenerate all production secrets** (see [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md)):
   - `DJANGO_SECRET_KEY` (treat committed key as permanently compromised; do NOT add to `DJANGO_SECRET_KEY_FALLBACKS`).
   - `JWT_SIGNING_KEY` (independent from Django secret).
   - `SHARE_LINK_ENCRYPTION_KEY` (use `MultiFernet` + `manage.py rotate_share_link_keys` if migrating existing share links).
   - `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`, `EMAIL_HOST_PASSWORD`.
4. **Provision TLS & public S3 endpoint**: Configure Let's Encrypt certs for `drive.example.com` and `s3.example.com` (keeping `client_max_body_size 0` and `proxy_request_buffering off` for S3).
5. **Enforce single `celery_beat` replica** in production orchestration.
6. **Optional hardening follow-ups**:
   - Add `Collate(Lower("email"), "C")` index on `CustomUser` for large-scale prefix search.
   - Add a RustFS service container to GitHub Actions CI for live S3 integration tests.
   - Re-run `npm audit fix` only after verifying ESLint major compatibility.
   - Add automated monitoring/alerting for `PendingStorageCleanup` rows with `status='failed'` and `ZipExportJob` failures.
   - Schedule offsite cron backups using `deploy/scripts/backup_postgres.sh` and `rclone sync` for RustFS.
