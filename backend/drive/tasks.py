from __future__ import annotations

import logging
import os
from datetime import timedelta
from uuid import UUID

from celery import shared_task
from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from api.storage import (
    StorageError,
    abort_multipart_upload,
    delete_object,
    ensure_bucket_ready,
    generate_object_key,
    upload_fileobj,
)
from drive.models import FileObject, Folder, PendingStorageCleanup, ZipExportJob

logger = logging.getLogger(__name__)


def _normalize_cleanup_item(item: dict) -> dict | None:
    object_key = (item.get("object_key") or "").strip()
    if not object_key:
        return None
    upload_id = (item.get("upload_id") or "").strip()
    status = item.get("status")
    action = item.get("action")
    if not action:
        if upload_id and status in {
            FileObject.Status.UPLOADING,
            FileObject.Status.FINALIZING,
        }:
            action = PendingStorageCleanup.Action.ABORT_MULTIPART
        else:
            action = PendingStorageCleanup.Action.DELETE_OBJECT
    return {
        "object_key": object_key,
        "upload_id": upload_id if action == PendingStorageCleanup.Action.ABORT_MULTIPART else "",
        "action": action,
    }


def enqueue_storage_cleanup(items: list[dict]) -> list[PendingStorageCleanup]:
    """
    Persist durable PendingStorageCleanup outbox records inside the caller's
    transaction so storage failures can never silently orphan objects.
    """
    rows: list[PendingStorageCleanup] = []
    now = timezone.now()
    for raw in items:
        norm = _normalize_cleanup_item(raw)
        if not norm:
            continue
        rows.append(
            PendingStorageCleanup(
                object_key=norm["object_key"],
                upload_id=norm["upload_id"],
                action=norm["action"],
                status=PendingStorageCleanup.Status.PENDING,
                next_retry_at=now,
            )
        )
    if not rows:
        return []
    return PendingStorageCleanup.objects.bulk_create(rows)


def _execute_cleanup_record(record: PendingStorageCleanup) -> None:
    if (
        record.action == PendingStorageCleanup.Action.ABORT_MULTIPART
        and record.upload_id
    ):
        abort_multipart_upload(
            object_key=record.object_key,
            upload_id=record.upload_id,
        )
    else:
        delete_object(record.object_key)


def _clean_single_item(item: dict) -> bool:
    """Backward-compatible single-item cleanup helper returning True on success."""
    norm = _normalize_cleanup_item(item)
    if not norm:
        return True
    try:
        if (
            norm["action"] == PendingStorageCleanup.Action.ABORT_MULTIPART
            and norm["upload_id"]
        ):
            abort_multipart_upload(
                object_key=norm["object_key"],
                upload_id=norm["upload_id"],
            )
        else:
            delete_object(norm["object_key"])
        return True
    except StorageError as exc:
        logger.warning(
            "Storage cleanup failed for action=%s key=%s upload_id=%s: %s",
            norm["action"],
            norm["object_key"],
            norm["upload_id"],
            exc,
        )
        return False


def dispatch_pending_cleanups() -> None:
    """Trigger background processing of PendingStorageCleanup rows after commit."""
    try:
        process_pending_storage_cleanups_task.delay()
    except Exception:
        logger.warning(
            "Celery broker unavailable; pending storage cleanups remain queued "
            "in DB for scheduled retry."
        )


def dispatch_storage_cleanup(items: list[dict]) -> None:
    """Persist cleanup items in the durable outbox and schedule async execution."""
    if not items:
        return
    enqueue_storage_cleanup(items)
    dispatch_pending_cleanups()


@shared_task(bind=True, acks_late=True, max_retries=3, default_retry_delay=60)
def cleanup_storage_items_task(self, items: list[dict]) -> int:
    """Backward-compatible wrapper that routes items through the durable outbox."""
    if not items:
        return 0
    enqueue_storage_cleanup(items)
    return process_pending_storage_cleanups_task.run()


@shared_task(bind=True, acks_late=True)
def process_pending_storage_cleanups_task(self, batch_size: int | None = None) -> int:
    """
    Process due PendingStorageCleanup rows with row-level skip_locked to prevent
    duplicate work across workers, using exponential backoff on transient failures.
    """
    limit = int(batch_size or getattr(settings, "DRIVE_CLEANUP_BATCH_SIZE", 200))
    now = timezone.now()

    with transaction.atomic():
        claimed = list(
            PendingStorageCleanup.objects.select_for_update(skip_locked=True)
            .filter(
                status=PendingStorageCleanup.Status.PENDING,
                next_retry_at__lte=now,
            )
            .order_by("next_retry_at", "created_at")[:limit]
        )
        if not claimed:
            return 0
        # Push next_retry_at forward while executing so another worker cannot pick these up
        lease_until = now + timedelta(minutes=10)
        PendingStorageCleanup.objects.filter(id__in=[c.pk for c in claimed]).update(
            next_retry_at=lease_until
        )

    completed = 0
    for record in claimed:
        try:
            _execute_cleanup_record(record)
            PendingStorageCleanup.objects.filter(pk=record.pk).update(
                status=PendingStorageCleanup.Status.COMPLETED,
                last_error="",
                updated_at=timezone.now(),
            )
            completed += 1
        except Exception as exc:
            attempts = record.attempts + 1
            if attempts >= record.max_attempts:
                new_status = PendingStorageCleanup.Status.FAILED
                next_retry = timezone.now()
                logger.error(
                    "Storage cleanup permanently failed after %s attempts for %s (%s): %s",
                    attempts,
                    record.object_key,
                    record.action,
                    exc,
                )
            else:
                new_status = PendingStorageCleanup.Status.PENDING
                backoff_seconds = min((2**attempts) * 60, 86400)
                next_retry = timezone.now() + timedelta(seconds=backoff_seconds)
                logger.warning(
                    "Storage cleanup attempt %s/%s failed for %s (%s), retrying in %ss: %s",
                    attempts,
                    record.max_attempts,
                    record.object_key,
                    record.action,
                    backoff_seconds,
                    exc,
                )
            PendingStorageCleanup.objects.filter(pk=record.pk).update(
                status=new_status,
                attempts=attempts,
                next_retry_at=next_retry,
                last_error=str(exc)[:1000],
                updated_at=timezone.now(),
            )

    return completed


@shared_task(acks_late=True)
def cleanup_stale_uploads_task(batch_size: int | None = None) -> int:
    hours = int(getattr(settings, "DRIVE_STALE_UPLOAD_HOURS", 24))
    limit = int(batch_size or getattr(settings, "DRIVE_CLEANUP_BATCH_SIZE", 200))
    cutoff = timezone.now() - timedelta(hours=hours)
    total_deleted = 0

    while True:
        with transaction.atomic():
            stale_items = list(
                FileObject.objects.select_for_update(skip_locked=True)
                .filter(
                    status__in=[
                        FileObject.Status.UPLOADING,
                        FileObject.Status.FINALIZING,
                        FileObject.Status.ABORTED,
                    ],
                    created_at__lt=cutoff,
                )
                .order_by("created_at")
                .values("id", "object_key", "upload_id", "status")[:limit]
            )
            if not stale_items:
                break

            enqueue_storage_cleanup(stale_items)
            ids = [item["id"] for item in stale_items]
            deleted, _ = FileObject.objects.filter(id__in=ids).delete()
            total_deleted += deleted

        if len(stale_items) < limit:
            break

    if total_deleted > 0:
        dispatch_pending_cleanups()
    return total_deleted


@shared_task(acks_late=True)
def purge_expired_trash_task(batch_size: int | None = None) -> int:
    days = int(getattr(settings, "DRIVE_TRASH_RETENTION_DAYS", 30))
    limit = int(batch_size or getattr(settings, "DRIVE_CLEANUP_BATCH_SIZE", 200))
    cutoff = timezone.now() - timedelta(days=days)

    from drive.services import collect_descendant_folder_ids

    total_removed = 0

    # 1. Purge expired trashed folders in bounded batches
    while True:
        expired_folders = list(
            Folder.objects.filter(
                is_trashed=True,
                is_root=False,
                trashed_at__lt=cutoff,
            )
            .order_by("trashed_at")
            .values("id", "owner_id")[:limit]
        )
        if not expired_folders:
            break

        folder_ids_to_delete = set()
        for row in expired_folders:
            if row["id"] not in folder_ids_to_delete:
                folder_ids_to_delete.update(
                    collect_descendant_folder_ids(row["id"], row["owner_id"])
                )

        with transaction.atomic():
            files_in_folders = list(
                FileObject.objects.filter(folder_id__in=folder_ids_to_delete).values(
                    "id", "object_key", "upload_id", "status"
                )
            )
            if files_in_folders:
                enqueue_storage_cleanup(files_in_folders)
                FileObject.objects.filter(
                    id__in=[f["id"] for f in files_in_folders]
                ).delete()
            Folder.objects.filter(id__in=folder_ids_to_delete, is_root=False).delete()
            total_removed += len(files_in_folders) + len(folder_ids_to_delete)

        if len(expired_folders) < limit:
            break

    # 2. Purge standalone expired trashed files in bounded batches
    while True:
        with transaction.atomic():
            expired_files = list(
                FileObject.objects.select_for_update(skip_locked=True)
                .filter(is_trashed=True, trashed_at__lt=cutoff)
                .order_by("trashed_at")
                .values("id", "object_key", "upload_id", "status")[:limit]
            )
            if not expired_files:
                break
            enqueue_storage_cleanup(expired_files)
            FileObject.objects.filter(id__in=[f["id"] for f in expired_files]).delete()
            total_removed += len(expired_files)

        if len(expired_files) < limit:
            break

    if total_removed > 0:
        dispatch_pending_cleanups()
    return total_removed


@shared_task(acks_late=True)
def cleanup_expired_zip_exports_task(batch_size: int | None = None) -> int:
    limit = int(batch_size or getattr(settings, "DRIVE_CLEANUP_BATCH_SIZE", 200))
    now = timezone.now()
    stale_processing_cutoff = now - timedelta(hours=1)
    total_cleaned = 0

    while True:
        with transaction.atomic():
            expired_jobs = list(
                ZipExportJob.objects.select_for_update(skip_locked=True)
                .filter(
                    Q(expires_at__isnull=False, expires_at__lte=now)
                    | Q(
                        status=ZipExportJob.Status.FAILED,
                        updated_at__lt=stale_processing_cutoff,
                    )
                    | Q(
                        status=ZipExportJob.Status.PROCESSING,
                        updated_at__lt=stale_processing_cutoff,
                    )
                )
                .order_by("created_at")[:limit]
            )
            if not expired_jobs:
                break

            cleanup_items = [
                {"object_key": j.object_key, "action": PendingStorageCleanup.Action.DELETE_OBJECT}
                for j in expired_jobs
                if j.object_key
            ]
            if cleanup_items:
                enqueue_storage_cleanup(cleanup_items)
            ZipExportJob.objects.filter(id__in=[j.pk for j in expired_jobs]).delete()
            total_cleaned += len(expired_jobs)

        if len(expired_jobs) < limit:
            break

    if total_cleaned > 0:
        dispatch_pending_cleanups()
    return total_cleaned


@shared_task(bind=True, acks_late=True, max_retries=2, default_retry_delay=15)
def generate_zip_export_task(self, job_id: str) -> str:
    """Build a folder ZIP archive in a worker temp file and upload it to RustFS."""
    from drive.services import _build_folder_zip_temp_file

    try:
        job_uuid = UUID(str(job_id))
    except (ValueError, TypeError):
        return "invalid_job_id"

    with transaction.atomic():
        job = (
            ZipExportJob.objects.select_for_update(of=("self",))
            .select_related("folder", "share_link", "user_share")
            .filter(pk=job_uuid)
            .first()
        )
        if not job:
            return "missing"
        if job.status == ZipExportJob.Status.READY:
            return "ready"
        job.status = ZipExportJob.Status.PROCESSING
        job.save(update_fields=["status", "updated_at"])

    tmp_file = None
    object_key = ""
    try:
        # Validate share is still active before generating
        if job.share_link_id and not job.share_link.is_active:
            raise ValueError("Share link is no longer active.")
        if job.share_link_id and not job.share_link.allow_download:
            raise ValueError("Downloads are disabled for this share link.")
        if job.user_share_id and not job.user_share.is_active:
            raise ValueError("Share is no longer active.")
        if job.user_share_id and not job.user_share.allow_download:
            raise ValueError("Downloads are disabled for this share.")

        tmp_file, zip_filename, zip_size = _build_folder_zip_temp_file(job.folder)
        ensure_bucket_ready()
        object_key = generate_object_key(prefix="tmp/zips", extension=".zip")
        upload_fileobj(
            tmp_file,
            object_key=object_key,
            content_type="application/zip",
            cache_control="private, no-store",
        )

        ttl = int(getattr(settings, "DRIVE_ZIP_EXPORT_TTL_SECONDS", 1800))
        with transaction.atomic():
            locked = ZipExportJob.objects.select_for_update().filter(pk=job_uuid).first()
            if not locked:
                enqueue_storage_cleanup(
                    [{"object_key": object_key, "action": PendingStorageCleanup.Action.DELETE_OBJECT}]
                )
                dispatch_pending_cleanups()
                return "missing"
            locked.status = ZipExportJob.Status.READY
            locked.object_key = object_key
            locked.zip_filename = zip_filename
            locked.zip_size = zip_size
            locked.error_message = ""
            locked.expires_at = timezone.now() + timedelta(seconds=ttl)
            locked.save(
                update_fields=[
                    "status",
                    "object_key",
                    "zip_filename",
                    "zip_size",
                    "error_message",
                    "expires_at",
                    "updated_at",
                ]
            )
        return "ready"
    except Exception as exc:
        logger.exception("Async ZIP export failed for job %s", job_id)
        if object_key:
            enqueue_storage_cleanup(
                [{"object_key": object_key, "action": PendingStorageCleanup.Action.DELETE_OBJECT}]
            )
            dispatch_pending_cleanups()
        ZipExportJob.objects.filter(pk=job_uuid).update(
            status=ZipExportJob.Status.FAILED,
            error_message=str(exc)[:500],
            expires_at=timezone.now() + timedelta(minutes=30),
            updated_at=timezone.now(),
        )
        return "failed"
    finally:
        if tmp_file is not None:
            try:
                tmp_file.close()
            except Exception:
                pass
            name = getattr(tmp_file, "name", None)
            if isinstance(name, str) and os.path.exists(name):
                try:
                    os.unlink(name)
                except OSError:
                    pass
