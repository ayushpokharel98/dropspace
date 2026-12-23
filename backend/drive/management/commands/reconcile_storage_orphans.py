from __future__ import annotations

from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand
from django.utils import timezone

from api.storage import list_bucket_objects, list_multipart_uploads
from drive.models import FileObject, PendingStorageCleanup, ZipExportJob
from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

User = get_user_model()


class Command(BaseCommand):
    help = (
        "Reconcile RustFS objects and active multipart uploads against the database. "
        "Runs in --dry-run mode by default; pass --delete to enqueue orphaned items "
        "into PendingStorageCleanup."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--min-age-hours",
            type=int,
            default=None,
            help="Minimum age in hours before an unreferenced object is considered orphaned.",
        )
        parser.add_argument(
            "--delete",
            action="store_true",
            help="Enqueue discovered orphans into PendingStorageCleanup and dispatch Celery.",
        )

    def handle(self, *args, **options):
        min_age_hours = options["min_age_hours"]
        if min_age_hours is None:
            min_age_hours = int(getattr(settings, "DRIVE_STALE_UPLOAD_HOURS", 24))
        should_delete: bool = options["delete"]
        cutoff = timezone.now() - timedelta(hours=min_age_hours)

        referenced_keys: set[str] = set(
            FileObject.objects.values_list("object_key", flat=True).iterator(chunk_size=1000)
        )
        referenced_keys.update(
            User.objects.exclude(profile_picture_key="")
            .values_list("profile_picture_key", flat=True)
            .iterator(chunk_size=1000)
        )
        referenced_keys.update(
            ZipExportJob.objects.exclude(object_key="")
            .values_list("object_key", flat=True)
            .iterator(chunk_size=1000)
        )
        active_upload_ids: set[str] = set(
            FileObject.objects.exclude(upload_id="")
            .values_list("upload_id", flat=True)
            .iterator(chunk_size=1000)
        )

        orphan_objects: list[dict] = []
        for obj in list_bucket_objects():
            key = obj.get("Key", "")
            last_mod = obj.get("LastModified")
            if not key or key in referenced_keys:
                continue
            if last_mod and last_mod > cutoff:
                continue
            orphan_objects.append(
                {
                    "object_key": key,
                    "action": PendingStorageCleanup.Action.DELETE_OBJECT,
                }
            )

        orphan_uploads: list[dict] = []
        for mp in list_multipart_uploads():
            key = mp.get("Key", "")
            upload_id = mp.get("UploadId", "")
            initiated = mp.get("Initiated")
            if not key or not upload_id or upload_id in active_upload_ids:
                continue
            if initiated and initiated > cutoff:
                continue
            orphan_uploads.append(
                {
                    "object_key": key,
                    "upload_id": upload_id,
                    "action": PendingStorageCleanup.Action.ABORT_MULTIPART,
                }
            )

        self.stdout.write(
            f"Found {len(orphan_objects)} orphan object(s) and "
            f"{len(orphan_uploads)} orphan multipart upload(s) older than {min_age_hours}h."
        )

        if should_delete and (orphan_objects or orphan_uploads):
            enqueue_storage_cleanup(orphan_objects + orphan_uploads)
            dispatch_pending_cleanups()
            self.stdout.write(
                self.style.SUCCESS(
                    f"Enqueued {len(orphan_objects) + len(orphan_uploads)} item(s) for cleanup."
                )
            )
        elif not should_delete:
            self.stdout.write("Dry run only. Pass --delete to enqueue cleanup.")
