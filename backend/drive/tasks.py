from __future__ import annotations

import logging
from datetime import timedelta

from celery import shared_task
from django.conf import settings
from django.utils import timezone

from api.storage import StorageError, abort_multipart_upload, delete_object
from drive.models import FileObject, Folder

logger = logging.getLogger(__name__)


def _clean_single_item(item: dict) -> None:
    object_key = item.get("object_key")
    upload_id = item.get("upload_id")
    status = item.get("status")

    if upload_id and status == FileObject.Status.UPLOADING:
        try:
            abort_multipart_upload(object_key=object_key, upload_id=upload_id)
            return
        except StorageError:
            logger.warning("Failed to abort multipart upload %s for %s", upload_id, object_key)

    if object_key:
        try:
            delete_object(object_key)
        except StorageError:
            logger.warning("Failed to delete object %s from storage", object_key)


@shared_task(bind=True, max_retries=3, default_retry_delay=60)
def cleanup_storage_items_task(self, items: list[dict]) -> int:
    cleaned = 0
    for item in items:
        _clean_single_item(item)
        cleaned += 1
    return cleaned


def dispatch_storage_cleanup(items: list[dict]) -> None:
    if not items:
        return
    try:
        cleanup_storage_items_task.delay(items)
    except Exception:
        logger.warning("Celery broker unavailable; executing storage cleanup synchronously.")
        for item in items:
            _clean_single_item(item)


@shared_task
def cleanup_stale_uploads_task() -> int:
    hours = int(getattr(settings, "DRIVE_STALE_UPLOAD_HOURS", 24))
    cutoff = timezone.now() - timedelta(hours=hours)

    stale_qs = FileObject.objects.filter(
        status__in=[FileObject.Status.UPLOADING, FileObject.Status.ABORTED],
        created_at__lt=cutoff,
    )
    stale_items = list(stale_qs.values("id", "object_key", "upload_id", "status"))
    if not stale_items:
        return 0

    for item in stale_items:
        _clean_single_item(item)

    ids = [item["id"] for item in stale_items]
    deleted, _ = FileObject.objects.filter(id__in=ids).delete()
    return deleted


@shared_task
def purge_expired_trash_task() -> int:
    days = int(getattr(settings, "DRIVE_TRASH_RETENTION_DAYS", 30))
    cutoff = timezone.now() - timedelta(days=days)

    from drive.services import collect_descendant_folder_ids

    expired_folders = list(
        Folder.objects.filter(
            is_trashed=True,
            is_root=False,
            trashed_at__lt=cutoff,
        ).values("id", "owner_id")
    )

    folder_ids_to_delete = set()
    for row in expired_folders:
        if row["id"] not in folder_ids_to_delete:
            folder_ids_to_delete.update(
                collect_descendant_folder_ids(row["id"], row["owner_id"])
            )

    expired_files_qs = FileObject.objects.filter(
        is_trashed=True,
        trashed_at__lt=cutoff,
    )
    if folder_ids_to_delete:
        expired_files_qs = expired_files_qs | FileObject.objects.filter(
            folder_id__in=folder_ids_to_delete
        )

    files_to_clean = list(
        expired_files_qs.distinct().values("id", "object_key", "upload_id", "status")
    )

    for item in files_to_clean:
        _clean_single_item(item)

    if files_to_clean:
        FileObject.objects.filter(id__in=[f["id"] for f in files_to_clean]).delete()
    if folder_ids_to_delete:
        Folder.objects.filter(id__in=folder_ids_to_delete, is_root=False).delete()

    return len(files_to_clean) + len(folder_ids_to_delete)
