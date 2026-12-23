"""
Django settings for api project.

Security-hardened configuration driven exclusively by environment variables.
Production mode (DJANGO_DEBUG=0, the default) fails closed if required secrets
or host configuration are missing, weak, or match the previously committed key.
"""

from datetime import timedelta
import os
from pathlib import Path

from corsheaders.defaults import default_headers
from cryptography.fernet import Fernet
from django.core.exceptions import ImproperlyConfigured

# Build paths inside the project like this: BASE_DIR / 'subdir'.
BASE_DIR = Path(__file__).resolve().parent.parent

# Previously committed signing key — MUST be treated as permanently compromised.
COMPROMISED_SECRET_KEY = (
    "django-insecure-4sq7-g8gn6@)v++ax=lx@a&8-qm(llg+f28d)l#r+sk^y&m00("
)


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_list(name: str, default: tuple[str, ...] = ()) -> list[str]:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return list(default)
    return [item.strip() for item in raw.split(",") if item.strip()]


# ------------------------------------------------------------------
# Core Environment & Secret Management
# ------------------------------------------------------------------

# Fail-safe default: DEBUG is OFF unless explicitly enabled.
DEBUG = _env_bool("DJANGO_DEBUG", default=False)

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "").strip()
if not SECRET_KEY:
    if DEBUG and _env_bool("DJANGO_ALLOW_INSECURE_DEV_KEY", default=False):
        SECRET_KEY = "dev-only-ephemeral-insecure-key-do-not-use-in-production"
    else:
        raise ImproperlyConfigured(
            "DJANGO_SECRET_KEY must be set in the environment."
        )

if not DEBUG:
    if SECRET_KEY == COMPROMISED_SECRET_KEY:
        raise ImproperlyConfigured(
            "DJANGO_SECRET_KEY matches the previously committed compromised key. "
            "Generate a new random secret immediately."
        )
    if SECRET_KEY.startswith("dev-only") or len(SECRET_KEY) < 32:
        raise ImproperlyConfigured(
            "DJANGO_SECRET_KEY in production must be a strong random value "
            "(at least 32 characters) and must not start with 'dev-only'."
        )

SECRET_KEY_FALLBACKS = _env_list("DJANGO_SECRET_KEY_FALLBACKS")
if not DEBUG and COMPROMISED_SECRET_KEY in SECRET_KEY_FALLBACKS:
    raise ImproperlyConfigured(
        "DJANGO_SECRET_KEY_FALLBACKS must not include the compromised key."
    )

# Independent JWT signing key (never reuse Django SECRET_KEY in production).
JWT_SIGNING_KEY = os.environ.get("JWT_SIGNING_KEY", "").strip()
if not JWT_SIGNING_KEY:
    if DEBUG:
        JWT_SIGNING_KEY = f"dev-jwt-{SECRET_KEY}"
    else:
        raise ImproperlyConfigured(
            "JWT_SIGNING_KEY must be set to an independent random secret in production."
        )

if not DEBUG:
    if JWT_SIGNING_KEY == COMPROMISED_SECRET_KEY:
        raise ImproperlyConfigured(
            "JWT_SIGNING_KEY must not match the compromised Django secret."
        )
    if JWT_SIGNING_KEY == SECRET_KEY:
        raise ImproperlyConfigured(
            "JWT_SIGNING_KEY must be independent from DJANGO_SECRET_KEY."
        )
    if JWT_SIGNING_KEY.startswith("dev-only") or len(JWT_SIGNING_KEY) < 32:
        raise ImproperlyConfigured(
            "JWT_SIGNING_KEY in production must be at least 32 characters."
        )

# Share-link Fernet encryption key(s) (comma-separated for MultiFernet rotation: newest,old,...).
SHARE_LINK_ENCRYPTION_KEY = os.environ.get("SHARE_LINK_ENCRYPTION_KEY", "").strip()
if not DEBUG:
    _fernet_keys = [k.strip() for k in SHARE_LINK_ENCRYPTION_KEY.split(",") if k.strip()]
    if not _fernet_keys:
        raise ImproperlyConfigured(
            "SHARE_LINK_ENCRYPTION_KEY must be configured in production."
        )
    try:
        for _fk in _fernet_keys:
            Fernet(_fk.encode("utf-8"))
    except (ValueError, TypeError) as exc:
        raise ImproperlyConfigured(
            "SHARE_LINK_ENCRYPTION_KEY must contain valid 32-byte url-safe base64 Fernet key(s)."
        ) from exc

# ------------------------------------------------------------------
# Hosts, CORS, CSRF & Proxy Security
# ------------------------------------------------------------------

ALLOWED_HOSTS = _env_list(
    "DJANGO_ALLOWED_HOSTS",
    default=("localhost", "127.0.0.1") if DEBUG else (),
)
if not DEBUG and not ALLOWED_HOSTS:
    raise ImproperlyConfigured(
        "DJANGO_ALLOWED_HOSTS must be explicitly set in production."
    )

CORS_ALLOWED_ORIGINS = _env_list(
    "CORS_ALLOWED_ORIGINS",
    default=("http://localhost:5173", "http://127.0.0.1:5173") if DEBUG else (),
)
CORS_ALLOW_CREDENTIALS = True
CORS_ALLOW_HEADERS = [
    *default_headers,
    "x-share-unlock-token",
]
CORS_EXPOSE_HEADERS = [
    "Content-Disposition",
]

CSRF_TRUSTED_ORIGINS = _env_list(
    "CSRF_TRUSTED_ORIGINS",
    default=("http://localhost:5173", "http://127.0.0.1:5173") if DEBUG else (),
)
CSRF_COOKIE_NAME = "csrftoken"
CSRF_COOKIE_SECURE = _env_bool("CSRF_COOKIE_SECURE", default=not DEBUG)
CSRF_COOKIE_SAMESITE = os.environ.get("CSRF_COOKIE_SAMESITE", "Lax")

SESSION_COOKIE_SECURE = _env_bool("SESSION_COOKIE_SECURE", default=not DEBUG)
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = "Lax"

SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"
SECURE_REFERRER_POLICY = "same-origin"

if not DEBUG:
    SECURE_SSL_REDIRECT = _env_bool("DJANGO_SECURE_SSL_REDIRECT", default=True)
    SECURE_HSTS_SECONDS = int(os.environ.get("DJANGO_SECURE_HSTS_SECONDS", "31536000"))
    SECURE_HSTS_INCLUDE_SUBDOMAINS = _env_bool(
        "DJANGO_SECURE_HSTS_INCLUDE_SUBDOMAINS", default=True
    )
    SECURE_HSTS_PRELOAD = _env_bool("DJANGO_SECURE_HSTS_PRELOAD", default=True)
    if _env_bool("DJANGO_TRUST_PROXY", default=True):
        SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
        USE_X_FORWARDED_HOST = True
    # Allow internal HTTP health/readiness probes from container orchestrators/nginx
    SECURE_REDIRECT_EXEMPT = [r"^api/health/?$", r"^api/ready/?$"]
else:
    SECURE_SSL_REDIRECT = False

# ------------------------------------------------------------------
# Application Definition
# ------------------------------------------------------------------

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "rest_framework_simplejwt",
    "rest_framework_simplejwt.token_blacklist",
    "phonenumber_field",
    "corsheaders",
    "users",
    "drive",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "api.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "api.wsgi.application"

# ------------------------------------------------------------------
# Database
# ------------------------------------------------------------------

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.environ.get("POSTGRES_DB"),
        "USER": os.environ.get("POSTGRES_USER"),
        "PASSWORD": os.environ.get("POSTGRES_PASSWORD"),
        "HOST": os.environ.get("POSTGRES_HOST"),
        "PORT": os.environ.get("POSTGRES_PORT", "5432"),
        "CONN_MAX_AGE": int(os.environ.get("DB_CONN_MAX_AGE", "60")),
        "CONN_HEALTH_CHECKS": True,
        "OPTIONS": {
            "connect_timeout": int(os.environ.get("DB_CONNECT_TIMEOUT", "10")),
        },
    }
}

# ------------------------------------------------------------------
# Password Validation & Auth Model
# ------------------------------------------------------------------

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

AUTH_USER_MODEL = "users.CustomUser"
PHONENUMBER_DEFAULT_REGION = os.environ.get("PHONENUMBER_DEFAULT_REGION", "NP")

# ------------------------------------------------------------------
# Internationalization & Static Files
# ------------------------------------------------------------------

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

# ------------------------------------------------------------------
# JWT & Auth Cookies
# ------------------------------------------------------------------

JWT_COOKIE_ACCESS = "dropspace_access"
JWT_COOKIE_REFRESH = "dropspace_refresh"
JWT_COOKIE_SECURE = _env_bool("JWT_COOKIE_SECURE", default=not DEBUG)
JWT_COOKIE_SAMESITE = os.environ.get("JWT_COOKIE_SAMESITE", "Lax")
JWT_COOKIE_HTTP_ONLY = True

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(
        minutes=int(os.environ.get("JWT_ACCESS_MINUTES", "10"))
    ),
    "REFRESH_TOKEN_LIFETIME": timedelta(
        days=int(os.environ.get("JWT_REFRESH_DAYS", "7"))
    ),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "SIGNING_KEY": JWT_SIGNING_KEY,
    "ALGORITHM": "HS256",
    "AUTH_HEADER_TYPES": ("Bearer",),
    "USER_ID_FIELD": "id",
    "USER_ID_CLAIM": "user_id",
    "UPDATE_LAST_LOGIN": True,
}

# ------------------------------------------------------------------
# RustFS / S3 Object Storage
# ------------------------------------------------------------------

AWS_STORAGE_BUCKET_NAME = os.environ["AWS_STORAGE_BUCKET_NAME"]
AWS_S3_ENDPOINT_URL = os.environ["AWS_S3_ENDPOINT_URL"]
AWS_S3_REGION_NAME = os.environ.get("AWS_S3_REGION_NAME", "us-east-1")
AWS_ACCESS_KEY_ID = os.environ["AWS_ACCESS_KEY_ID"]
AWS_SECRET_ACCESS_KEY = os.environ["AWS_SECRET_ACCESS_KEY"]
AWS_S3_PUBLIC_ENDPOINT_URL = os.environ.get(
    "AWS_S3_PUBLIC_ENDPOINT_URL", AWS_S3_ENDPOINT_URL
)

# ------------------------------------------------------------------
# Redis Cache & Celery Configuration
# ------------------------------------------------------------------

CELERY_BROKER_URL = os.environ.get("CELERY_BROKER_URL", "redis://redis:6379/0")
CELERY_RESULT_BACKEND = os.environ.get("CELERY_RESULT_BACKEND", "redis://redis:6379/1")
REDIS_CACHE_URL = os.environ.get("REDIS_CACHE_URL", "redis://redis:6379/2")

CELERY_ACCEPT_CONTENT = ["json"]
CELERY_TASK_SERIALIZER = "json"
CELERY_RESULT_SERIALIZER = "json"
CELERY_TASK_ACKS_LATE = True
CELERY_TASK_REJECT_ON_WORKER_LOST = True
CELERY_WORKER_PREFETCH_MULTIPLIER = 1
CELERY_BROKER_CONNECTION_RETRY_ON_STARTUP = True
CELERY_TASK_TIME_LIMIT = int(os.environ.get("CELERY_TASK_TIME_LIMIT", "600"))
CELERY_TASK_SOFT_TIME_LIMIT = int(os.environ.get("CELERY_TASK_SOFT_TIME_LIMIT", "540"))

CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": REDIS_CACHE_URL,
        "TIMEOUT": 300,
    },
}

# ------------------------------------------------------------------
# Django REST Framework & Throttling
# ------------------------------------------------------------------

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "DEFAULT_THROTTLE_RATES": {
        # Auth & account security
        "auth_login": os.environ.get("THROTTLE_AUTH_LOGIN", "10/min"),
        "auth_register": os.environ.get("THROTTLE_AUTH_REGISTER", "5/hour"),
        "auth_refresh": os.environ.get("THROTTLE_AUTH_REFRESH", "60/min"),
        "auth_token_confirm": os.environ.get("THROTTLE_AUTH_TOKEN_CONFIRM", "15/min"),
        "resend_verification": os.environ.get("THROTTLE_RESEND_VERIFICATION", "3/hour"),
        "password_reset": os.environ.get("THROTTLE_PASSWORD_RESET", "5/hour"),
        "email_change": os.environ.get("THROTTLE_EMAIL_CHANGE", "5/day"),
        "profile_picture": os.environ.get("THROTTLE_PROFILE_PICTURE", "120/min"),
        # Public sharing (anonymous & owner)
        "public_share_verify_ip": os.environ.get(
            "THROTTLE_PUBLIC_SHARE_VERIFY_IP", "15/min"
        ),
        "public_share_verify_token": os.environ.get(
            "THROTTLE_PUBLIC_SHARE_VERIFY_TOKEN", "5/min"
        ),
        "public_share_read": os.environ.get("THROTTLE_PUBLIC_SHARE_READ", "120/min"),
        "public_share_download": os.environ.get(
            "THROTTLE_PUBLIC_SHARE_DOWNLOAD", "30/min"
        ),
        "public_share_zip": os.environ.get("THROTTLE_PUBLIC_SHARE_ZIP", "5/min"),
        "owner_public_link": os.environ.get("THROTTLE_OWNER_PUBLIC_LINK", "30/min"),
        # Drive & user-to-user sharing
        "drive_search": os.environ.get("THROTTLE_DRIVE_SEARCH", "60/min"),
        "share_user_search": os.environ.get("THROTTLE_SHARE_USER_SEARCH", "60/min"),
        "share_create": os.environ.get("THROTTLE_SHARE_CREATE", "30/min"),
        "share_bulk": os.environ.get("THROTTLE_SHARE_BULK", "10/min"),
        "share_update": os.environ.get("THROTTLE_SHARE_UPDATE", "60/min"),
        "share_revoke": os.environ.get("THROTTLE_SHARE_REVOKE", "60/min"),
    },
}

if not DEBUG:
    REST_FRAMEWORK["DEFAULT_RENDERER_CLASSES"] = [
        "rest_framework.renderers.JSONRenderer",
    ]

# ------------------------------------------------------------------
# Email Configuration
# ------------------------------------------------------------------

EMAIL_HOST = os.environ.get("EMAIL_HOST", "smtp.gmail.com")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "587"))
EMAIL_USE_TLS = _env_bool("EMAIL_USE_TLS", default=True)
EMAIL_HOST_USER = (
    os.environ.get("EMAIL_HOST_USER") or os.environ.get("EMAIL") or ""
).strip()
EMAIL_HOST_PASSWORD = (
    os.environ.get("EMAIL_HOST_PASSWORD") or os.environ.get("PASSWORD") or ""
).strip()
DEFAULT_FROM_EMAIL = (
    os.environ.get("DEFAULT_FROM_EMAIL") or EMAIL_HOST_USER or "noreply@dropspace.local"
)
EMAIL_TIMEOUT = int(os.environ.get("EMAIL_TIMEOUT", "15"))

_default_email_backend = (
    "django.core.mail.backends.smtp.EmailBackend"
    if (EMAIL_HOST_USER and EMAIL_HOST_PASSWORD) or not DEBUG
    else "django.core.mail.backends.console.EmailBackend"
)
EMAIL_BACKEND = os.environ.get("EMAIL_BACKEND", _default_email_backend)

FRONTEND_URL = (
    os.environ.get("FRONTEND_URL")
    or (CORS_ALLOWED_ORIGINS[0] if CORS_ALLOWED_ORIGINS else "http://localhost:5173")
).rstrip("/")

# ------------------------------------------------------------------
# Drive, Uploads, ZIP Exports & Cleanup Settings
# ------------------------------------------------------------------

DRIVE_USER_QUOTA_BYTES = int(
    os.environ.get("DRIVE_USER_QUOTA_BYTES", str(15 * 1024 * 1024 * 1024))
)  # 15 GiB per user
DRIVE_MULTIPART_THRESHOLD_BYTES = int(
    os.environ.get("DRIVE_MULTIPART_THRESHOLD_BYTES", str(10 * 1024 * 1024))
)  # 10 MiB
DRIVE_DEFAULT_PART_SIZE_BYTES = int(
    os.environ.get("DRIVE_DEFAULT_PART_SIZE_BYTES", str(5 * 1024 * 1024))
)  # 5 MiB minimum S3 part size
DRIVE_STALE_UPLOAD_HOURS = int(os.environ.get("DRIVE_STALE_UPLOAD_HOURS", "24"))
DRIVE_TRASH_RETENTION_DAYS = int(os.environ.get("DRIVE_TRASH_RETENTION_DAYS", "30"))
DRIVE_MAX_ZIP_DOWNLOAD_BYTES = int(
    os.environ.get("DRIVE_MAX_ZIP_DOWNLOAD_BYTES", str(500 * 1024 * 1024))
)
DRIVE_SYNC_ZIP_MAX_BYTES = int(
    os.environ.get("DRIVE_SYNC_ZIP_MAX_BYTES", str(50 * 1024 * 1024))
)  # 50 MiB sync streaming cap; larger folders use async ZIP job
DRIVE_MAX_CONCURRENT_SYNC_ZIPS = int(
    os.environ.get("DRIVE_MAX_CONCURRENT_SYNC_ZIPS", "4")
)
DRIVE_ZIP_EXPORT_TTL_SECONDS = int(
    os.environ.get("DRIVE_ZIP_EXPORT_TTL_SECONDS", "1800")
)  # 30 minutes
DRIVE_CLEANUP_BATCH_SIZE = int(os.environ.get("DRIVE_CLEANUP_BATCH_SIZE", "200"))

# Tighter presigned URL expiry windows (note: presigned URLs remain usable until expiry)
DRIVE_PRESIGNED_PREVIEW_EXPIRY = int(
    os.environ.get("DRIVE_PRESIGNED_PREVIEW_EXPIRY", "180")
)  # 3 min
DRIVE_PRESIGNED_SHARE_DOWNLOAD_EXPIRY = int(
    os.environ.get("DRIVE_PRESIGNED_SHARE_DOWNLOAD_EXPIRY", "300")
)  # 5 min
DRIVE_PRESIGNED_OWNER_DOWNLOAD_EXPIRY = int(
    os.environ.get("DRIVE_PRESIGNED_OWNER_DOWNLOAD_EXPIRY", "600")
)  # 10 min

# ------------------------------------------------------------------
# Celery Beat Periodic Tasks
# ------------------------------------------------------------------

CELERY_BEAT_SCHEDULE = {
    "process-pending-storage-cleanups-5m": {
        "task": "drive.tasks.process_pending_storage_cleanups_task",
        "schedule": timedelta(minutes=5),
    },
    "cleanup-stale-drive-uploads-hourly": {
        "task": "drive.tasks.cleanup_stale_uploads_task",
        "schedule": timedelta(hours=1),
    },
    "cleanup-expired-zip-exports-15m": {
        "task": "drive.tasks.cleanup_expired_zip_exports_task",
        "schedule": timedelta(minutes=15),
    },
    "purge-expired-drive-trash-daily": {
        "task": "drive.tasks.purge_expired_trash_task",
        "schedule": timedelta(days=1),
    },
    "cleanup-expired-action-tokens-daily": {
        "task": "users.tasks.cleanup_expired_action_tokens_task",
        "schedule": timedelta(days=1),
    },
}

# ------------------------------------------------------------------
# Logging
# ------------------------------------------------------------------

DJANGO_LOG_LEVEL = os.environ.get("DJANGO_LOG_LEVEL", "INFO").upper()

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "structured": {
            "format": (
                "%(asctime)s level=%(levelname)s logger=%(name)s "
                "pid=%(process)d message=%(message)s"
            ),
        },
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "structured",
        },
    },
    "root": {
        "handlers": ["console"],
        "level": DJANGO_LOG_LEVEL,
    },
    "loggers": {
        "django": {
            "handlers": ["console"],
            "level": os.environ.get("DJANGO_FRAMEWORK_LOG_LEVEL", "WARNING").upper(),
            "propagate": False,
        },
        "django.security": {
            "handlers": ["console"],
            "level": "WARNING",
            "propagate": False,
        },
        "drive": {
            "handlers": ["console"],
            "level": DJANGO_LOG_LEVEL,
            "propagate": False,
        },
        "users": {
            "handlers": ["console"],
            "level": DJANGO_LOG_LEVEL,
            "propagate": False,
        },
    },
}
