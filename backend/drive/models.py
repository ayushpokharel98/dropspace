import uuid
from django.conf import settings
from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower


class Folder(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="drive_folders",
    )
    parent = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="subfolders",
    )
    name = models.CharField(max_length=255)
    is_root = models.BooleanField(default=False)

    is_starred = models.BooleanField(default=False)
    is_trashed = models.BooleanField(default=False)
    trashed_at = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner"],
                condition=Q(is_root=True),
                name="unique_root_folder_per_user",
            ),
            models.UniqueConstraint(
                Lower("name"),
                "owner",
                "parent",
                condition=Q(is_trashed=False, parent__isnull=False),
                name="unique_active_folder_name_per_parent",
            ),
        ]
        indexes = [
            models.Index(
                fields=["owner", "parent", "is_trashed"],
                name="drive_folder_tree_idx",
            ),
            models.Index(
                fields=["owner", "is_trashed", "is_starred"],
                name="drive_folder_flags_idx",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.owner_id}:{self.name}"


class FileObject(models.Model):
    class Status(models.TextChoices):
        UPLOADING = "uploading", "Uploading"
        COMPLETED = "completed", "Completed"
        ABORTED = "aborted", "Aborted"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="drive_files",
    )
    folder = models.ForeignKey(
        Folder,
        on_delete=models.CASCADE,
        related_name="files",
    )

    original_name = models.CharField(max_length=255)
    object_key = models.CharField(max_length=512, unique=True)
    mime_type = models.CharField(max_length=127, default="application/octet-stream")
    size = models.BigIntegerField(default=0)

    part_size = models.BigIntegerField(null=True, blank=True)
    upload_id = models.CharField(max_length=255, blank=True)
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.UPLOADING,
    )

    is_starred = models.BooleanField(default=False)
    is_trashed = models.BooleanField(default=False)
    trashed_at = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                Lower("original_name"),
                "owner",
                "folder",
                condition=Q(is_trashed=False, status="completed"),
                name="unique_active_file_name_per_folder",
            ),
        ]
        indexes = [
            models.Index(
                fields=["owner", "folder", "status", "is_trashed"],
                name="drive_file_folder_idx",
            ),
            models.Index(
                fields=["owner", "status", "is_trashed", "updated_at"],
                name="drive_file_recent_idx",
            ),
            models.Index(
                fields=["status", "created_at"],
                name="drive_file_upload_cleanup_idx",
            ),
        ]

    @property
    def total_parts(self) -> int:
        if not self.upload_id or not self.part_size or self.part_size <= 0:
            return 1
        return max(1, (self.size + self.part_size - 1) // self.part_size)

    def __str__(self) -> str:
        return f"{self.owner_id}:{self.original_name} ({self.status})"
