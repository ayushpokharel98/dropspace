# Multi-stage Dockerfile supporting both local development and hardened production.

FROM python:3.15.2-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

# -------------------------------------------------------------------
# Development target (used by docker-compose.yml)
# -------------------------------------------------------------------
FROM base AS dev
COPY . .
CMD ["python", "manage.py", "runserver", "0.0.0.0:8000"]

# -------------------------------------------------------------------
# Production target (non-root user, Gunicorn, collected static files)
# -------------------------------------------------------------------
FROM base AS prod

RUN addgroup --system dropspace && adduser --system --ingroup dropspace dropspace \
    && mkdir -p /app/staticfiles /var/run/celery \
    && chown -R dropspace:dropspace /app /var/run/celery

COPY --chown=dropspace:dropspace . .

USER dropspace

EXPOSE 8000

CMD ["gunicorn", "api.wsgi:application", \
     "--bind", "0.0.0.0:8000", \
     "--workers", "4", \
     "--threads", "4", \
     "--worker-class", "gthread", \
     "--timeout", "120", \
     "--graceful-timeout", "30", \
     "--keep-alive", "5", \
     "--max-requests", "1000", \
     "--max-requests-jitter", "100", \
     "--access-logfile", "-", \
     "--error-logfile", "-"]
