from django.core.cache import cache
from django.db import connection
from django.http import JsonResponse
from django.views.decorators.http import require_GET


@require_GET
def health_view(request):
    """Fast liveness probe — does not touch external dependencies."""
    return JsonResponse({"status": "ok"}, status=200)


@require_GET
def ready_view(request):
    """Readiness probe verifying PostgreSQL and Redis connectivity."""
    checks: dict[str, str] = {}
    is_ready = True

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            cursor.fetchone()
        checks["database"] = "ok"
    except Exception:
        checks["database"] = "error"
        is_ready = False

    try:
        cache_key = "dropspace:ready_probe"
        cache.set(cache_key, "1", timeout=5)
        if cache.get(cache_key) == "1":
            checks["redis"] = "ok"
        else:
            checks["redis"] = "error"
            is_ready = False
    except Exception:
        checks["redis"] = "error"
        is_ready = False

    payload = {
        "status": "ready" if is_ready else "degraded",
        "checks": checks,
    }
    return JsonResponse(payload, status=200 if is_ready else 503)
