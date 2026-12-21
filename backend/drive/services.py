from __future__ import annotations

import logging
import math
import os
import re
from uuid import UUID

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from django.contrib.auth.hashers import make_password, check_password
from users.utils.action_tokens import generate_action_token, hash_action_token
from django.utils.timezone import timedelta

from api.storage import (
    ObjectNotFoundError,
    StorageError,
    abort_multipart_upload,
    complete_multipart_upload,
    create_multipart_upload,
    delete_object,
    ensure_bucket_ready,
    generate_download_url,
    generate_object_key,
    generate_part_upload_url,
    generate_upload_url,
    get_object_metadata,
    list_uploaded_parts,
)
from drive.crypto import encrypt_share_token
from drive.models import FileObject, Folder, ShareLink

logger = logging.getLogger(__name__)
User = get_user_model()

ROOT_FOLDER_NAME = "My Drive"
MAX_FOLDER_DEPTH = 40
MAX_PARTS = 10000
MIN_S3_PART_SIZE = 5 * 1024 * 1024  # 5 MiB

SAFE_INLINE_MIME_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "video/mp4",
    "video/webm",
    "audio/mpeg",
    "audio/wav",
    "audio/ogg",
    "application/pdf",
    "text/plain",
}


def validate_item_name(raw_name: str, *, label: str = "Name") -> str:
    if raw_name is None:
        raise ValidationError({label.lower(): f"{label} is required."})
    name = raw_name.strip()
    if not name:
        raise ValidationError({label.lower(): f"{label} cannot be empty."})
    if len(name) > 255:
        raise ValidationError({label.lower(): f"{label} cannot exceed 255 characters."})
    if name in {".", ".."}:
        raise ValidationError({label.lower(): f"Invalid {label.lower()}."})
    if re.search(r"[\x00-\x1f\x7f/\\]", name):
        raise ValidationError(
            {label.lower(): f"{label} cannot contain slashes or control characters."}
        )
    return name


def extract_safe_extension(filename: str) -> str:
    _, ext = os.path.splitext(filename)
    ext = ext.lower()
    if ext and re.fullmatch(r"\.[a-z0-9]{1,10}", ext):
        return ext
    return ""


def split_base_and_ext(filename: str) -> tuple[str, str]:
    base, ext = os.path.splitext(filename)
    if not base:
        return filename, ""
    return base, ext


def get_or_create_root_folder(user) -> Folder:
    root = Folder.objects.filter(owner=user, is_root=True).first()
    if root:
        if root.is_trashed:
            root.is_trashed = False
            root.trashed_at = None
            root.save(update_fields=["is_trashed", "trashed_at"])
        return root

    try:
        with transaction.atomic():
            root, _ = Folder.objects.get_or_create(
                owner=user,
                is_root=True,
                defaults={
                    "name": ROOT_FOLDER_NAME,
                    "parent": None,
                },
            )
            return root
    except IntegrityError:
        return Folder.objects.get(owner=user, is_root=True)


def resolve_folder_for_user(
    user,
    folder_identifier: str | UUID | None,
    *,
    include_trashed: bool = False,
) -> Folder:
    if not folder_identifier or str(folder_identifier).lower() == "root":
        return get_or_create_root_folder(user)

    try:
        folder_uuid = UUID(str(folder_identifier))
    except (ValueError, TypeError) as exc:
        raise NotFound("Folder not found.") from exc

    qs = Folder.objects.filter(owner=user, pk=folder_uuid)
    if not include_trashed:
        qs = qs.filter(is_trashed=False)

    folder = qs.first()
    if not folder:
        raise NotFound("Folder not found.")
    return folder


def get_folder_depth(folder: Folder) -> int:
    depth = 0
    current = folder
    seen: set[UUID] = set()
    while current is not None and current.pk not in seen:
        seen.add(current.pk)
        depth += 1
        current = current.parent
    return depth


def get_breadcrumbs(folder: Folder) -> list[dict]:
    crumbs: list[dict] = []
    current: Folder | None = folder
    seen: set[UUID] = set()

    while current is not None and current.pk not in seen:
        seen.add(current.pk)
        crumbs.append(
            {
                "id": str(current.pk),
                "name": ROOT_FOLDER_NAME if current.is_root else current.name,
                "is_root": current.is_root,
            }
        )
        current = current.parent

    crumbs.reverse()
    return crumbs


def would_create_cycle(folder_to_move: Folder, target_parent: Folder) -> bool:
    current: Folder | None = target_parent
    seen: set[UUID] = set()
    while current is not None and current.pk not in seen:
        if current.pk == folder_to_move.pk:
            return True
        seen.add(current.pk)
        current = current.parent
    return False


def collect_descendant_folder_ids(root_folder_id: UUID, owner_id: int) -> list[UUID]:
    """
    Breadth-first traversal returning [root_folder_id, ...all descendant folder IDs].
    """
    collected: list[UUID] = [root_folder_id]
    frontier: list[UUID] = [root_folder_id]
    seen: set[UUID] = {root_folder_id}

    while frontier:
        children = list(
            Folder.objects.filter(
                owner_id=owner_id, parent_id__in=frontier
            ).values_list("id", flat=True)
        )
        next_frontier = [cid for cid in children if cid not in seen]
        for cid in next_frontier:
            seen.add(cid)
            collected.append(cid)
        frontier = next_frontier

    return collected


def resolve_unique_folder_name(
    owner,
    parent: Folder,
    desired_name: str,
    *,
    exclude_id: UUID | None = None,
) -> str:
    base_name = validate_item_name(desired_name, label="Folder name")
    existing_qs = Folder.objects.filter(owner=owner, parent=parent, is_trashed=False)
    if exclude_id:
        existing_qs = existing_qs.exclude(pk=exclude_id)

    taken = {n.lower() for n in existing_qs.values_list("name", flat=True)}
    if base_name.lower() not in taken:
        return base_name

    counter = 1
    while True:
        suffix = f" ({counter})"
        candidate = f"{base_name[: 255 - len(suffix)]}{suffix}"
        if candidate.lower() not in taken:
            return candidate
        counter += 1


def resolve_unique_file_name(
    owner,
    folder: Folder,
    desired_name: str,
    *,
    include_uploading: bool = True,
    exclude_id: UUID | None = None,
) -> str:
    clean_name = validate_item_name(desired_name, label="Filename")
    statuses = [FileObject.Status.COMPLETED]
    if include_uploading:
        statuses.append(FileObject.Status.UPLOADING)

    existing_qs = FileObject.objects.filter(
        owner=owner,
        folder=folder,
        is_trashed=False,
        status__in=statuses,
    )
    if exclude_id:
        existing_qs = existing_qs.exclude(pk=exclude_id)

    taken = {n.lower() for n in existing_qs.values_list("original_name", flat=True)}
    if clean_name.lower() not in taken:
        return clean_name

    base, ext = split_base_and_ext(clean_name)
    counter = 1
    while True:
        suffix = f" ({counter}){ext}"
        trimmed_base = base[: max(1, 255 - len(suffix))]
        candidate = f"{trimmed_base}{suffix}"
        if candidate.lower() not in taken:
            return candidate
        counter += 1


def get_storage_usage(user) -> dict:
    quota_bytes = int(settings.DRIVE_USER_QUOTA_BYTES)
    completed_bytes = (
        FileObject.objects.filter(
            owner=user,
            status=FileObject.Status.COMPLETED,
        ).aggregate(total=Sum("size"))["total"]
        or 0
    )
    pending_bytes = (
        FileObject.objects.filter(
            owner=user,
            status=FileObject.Status.UPLOADING,
        ).aggregate(total=Sum("size"))["total"]
        or 0
    )
    return {
        "used_bytes": int(completed_bytes),
        "pending_bytes": int(pending_bytes),
        "quota_bytes": quota_bytes,
        "available_bytes": max(0, quota_bytes - int(completed_bytes)),
    }


def compute_part_size(total_size: int) -> int:
    default_part = max(MIN_S3_PART_SIZE, int(settings.DRIVE_DEFAULT_PART_SIZE_BYTES))
    if math.ceil(total_size / default_part) <= MAX_PARTS:
        return default_part
    min_needed = math.ceil(total_size / MAX_PARTS)
    one_mib = 1024 * 1024
    return int(math.ceil(min_needed / one_mib) * one_mib)


# ------------------------------------------------------------------
# Folder Operations
# ------------------------------------------------------------------


class DriveFolderService:
    @staticmethod
    @transaction.atomic
    def create_folder(
        user, *, name: str, parent_id: str | UUID | None = None
    ) -> Folder:
        clean_name = validate_item_name(name, label="Name")
        parent = resolve_folder_for_user(user, parent_id, include_trashed=False)

        if get_folder_depth(parent) >= MAX_FOLDER_DEPTH:
            raise ValidationError(
                {
                    "detail": f"Maximum folder nesting depth ({MAX_FOLDER_DEPTH}) reached."
                }
            )

        if Folder.objects.filter(
            owner=user,
            parent=parent,
            is_trashed=False,
            name__iexact=clean_name,
        ).exists():
            raise ValidationError(
                {"name": "A folder with this name already exists here."}
            )

        return Folder.objects.create(
            owner=user,
            parent=parent,
            name=clean_name,
            is_root=False,
        )

    @staticmethod
    @transaction.atomic
    def update_folder(
        user,
        *,
        folder_id: UUID,
        name: str | None = None,
        parent_id: str | UUID | None = None,
        is_starred: bool | None = None,
    ) -> Folder:
        folder = (
            Folder.objects.select_for_update()
            .filter(owner=user, pk=folder_id, is_trashed=False)
            .first()
        )
        if not folder:
            raise NotFound("Folder not found.")

        if folder.is_root:
            raise PermissionDenied("The root 'My Drive' folder cannot be modified.")

        target_parent = folder.parent
        if parent_id is not None:
            target_parent = resolve_folder_for_user(
                user, parent_id, include_trashed=False
            )
            if would_create_cycle(folder, target_parent):
                raise ValidationError(
                    {
                        "parent_id": "Cannot move a folder into itself or one of its subfolders."
                    }
                )
            if get_folder_depth(target_parent) >= MAX_FOLDER_DEPTH:
                raise ValidationError(
                    {
                        "parent_id": f"Maximum folder nesting depth ({MAX_FOLDER_DEPTH}) reached."
                    }
                )

        target_name = folder.name
        if name is not None:
            target_name = validate_item_name(name, label="Name")

        if (
            target_parent != folder.parent or target_name.lower() != folder.name.lower()
        ) and (
            Folder.objects.filter(
                owner=user,
                parent=target_parent,
                is_trashed=False,
                name__iexact=target_name,
            )
            .exclude(pk=folder.pk)
            .exists()
        ):
            raise ValidationError(
                {"name": "A folder with this name already exists in the destination."}
            )

        folder.parent = target_parent
        folder.name = target_name
        if is_starred is not None:
            folder.is_starred = is_starred
        folder.save(update_fields=["parent", "name", "is_starred", "updated_at"])
        return folder

    @staticmethod
    @transaction.atomic
    def trash_folder(user, *, folder_id: UUID) -> Folder:
        folder = (
            Folder.objects.select_for_update().filter(owner=user, pk=folder_id).first()
        )
        if not folder:
            raise NotFound("Folder not found.")
        if folder.is_root:
            raise PermissionDenied(
                "The root 'My Drive' folder cannot be moved to Trash."
            )

        if folder.is_trashed:
            return folder

        now = timezone.now()
        subtree_ids = collect_descendant_folder_ids(folder.pk, user.pk)

        Folder.objects.filter(owner=user, id__in=subtree_ids, is_trashed=False).update(
            is_trashed=True,
            trashed_at=now,
            updated_at=now,
        )
        FileObject.objects.filter(
            owner=user,
            folder_id__in=subtree_ids,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        ).update(
            is_trashed=True,
            trashed_at=now,
            updated_at=now,
        )
        folder.refresh_from_db()
        return folder

    @staticmethod
    @transaction.atomic
    def restore_folder(user, *, folder_id: UUID) -> Folder:
        folder = (
            Folder.objects.select_for_update(of=("self",))
            .select_related("parent")
            .filter(owner=user, pk=folder_id, is_trashed=True)
            .first()
        )
        if not folder:
            raise NotFound("Trashed folder not found.")

        target_parent = folder.parent
        if target_parent is None or target_parent.is_trashed:
            target_parent = get_or_create_root_folder(user)

        safe_name = resolve_unique_folder_name(
            user,
            target_parent,
            folder.name,
            exclude_id=folder.pk,
        )

        subtree_ids = collect_descendant_folder_ids(folder.pk, user.pk)
        now = timezone.now()

        folder.parent = target_parent
        folder.name = safe_name
        folder.is_trashed = False
        folder.trashed_at = None
        folder.save(
            update_fields=["parent", "name", "is_trashed", "trashed_at", "updated_at"]
        )

        Folder.objects.filter(owner=user, id__in=subtree_ids).exclude(
            pk=folder.pk
        ).update(
            is_trashed=False,
            trashed_at=None,
            updated_at=now,
        )
        FileObject.objects.filter(
            owner=user,
            folder_id__in=subtree_ids,
            status=FileObject.Status.COMPLETED,
        ).update(
            is_trashed=False,
            trashed_at=None,
            updated_at=now,
        )
        return folder

    @staticmethod
    @transaction.atomic
    def permanently_delete_folder(user, *, folder_id: UUID) -> int:
        folder = (
            Folder.objects.select_for_update().filter(owner=user, pk=folder_id).first()
        )
        if not folder:
            raise NotFound("Folder not found.")
        if folder.is_root:
            raise PermissionDenied("The root 'My Drive' folder cannot be deleted.")

        subtree_ids = collect_descendant_folder_ids(folder.pk, user.pk)
        files_to_clean = list(
            FileObject.objects.filter(owner=user, folder_id__in=subtree_ids).values(
                "object_key", "upload_id", "status"
            )
        )

        deleted_count = len(files_to_clean)
        folder.delete()

        if files_to_clean:
            from drive.tasks import dispatch_storage_cleanup

            transaction.on_commit(lambda: dispatch_storage_cleanup(files_to_clean))

        return deleted_count


# ------------------------------------------------------------------
# File & Trash Operations
# ------------------------------------------------------------------


class DriveFileService:
    @staticmethod
    @transaction.atomic
    def update_file(
        user,
        *,
        file_id: UUID,
        name: str | None = None,
        folder_id: str | UUID | None = None,
        is_starred: bool | None = None,
    ) -> FileObject:
        file_obj = (
            FileObject.objects.select_for_update()
            .filter(
                owner=user,
                pk=file_id,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
            )
            .first()
        )
        if not file_obj:
            raise NotFound("File not found.")

        target_folder = file_obj.folder
        if folder_id is not None:
            target_folder = resolve_folder_for_user(
                user, folder_id, include_trashed=False
            )

        target_name = file_obj.original_name
        if name is not None:
            target_name = validate_item_name(name, label="Name")

        if (
            target_folder != file_obj.folder
            or target_name.lower() != file_obj.original_name.lower()
        ) and (
            FileObject.objects.filter(
                owner=user,
                folder=target_folder,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
                original_name__iexact=target_name,
            )
            .exclude(pk=file_obj.pk)
            .exists()
        ):
            raise ValidationError(
                {
                    "name": "A file with this name already exists in the destination folder."
                }
            )

        file_obj.folder = target_folder
        file_obj.original_name = target_name
        if is_starred is not None:
            file_obj.is_starred = is_starred
        file_obj.save(
            update_fields=["folder", "original_name", "is_starred", "updated_at"]
        )
        return file_obj

    @staticmethod
    @transaction.atomic
    def trash_file(user, *, file_id: UUID) -> FileObject:
        file_obj = (
            FileObject.objects.select_for_update()
            .filter(owner=user, pk=file_id, status=FileObject.Status.COMPLETED)
            .first()
        )
        if not file_obj:
            raise NotFound("File not found.")
        if not file_obj.is_trashed:
            file_obj.is_trashed = True
            file_obj.trashed_at = timezone.now()
            file_obj.save(update_fields=["is_trashed", "trashed_at", "updated_at"])
        return file_obj

    @staticmethod
    @transaction.atomic
    def restore_file(user, *, file_id: UUID) -> FileObject:
        file_obj = (
            FileObject.objects.select_for_update(of=("self",))
            .select_related("folder")
            .filter(
                owner=user,
                pk=file_id,
                status=FileObject.Status.COMPLETED,
                is_trashed=True,
            )
            .first()
        )
        if not file_obj:
            raise NotFound("Trashed file not found.")

        target_folder = file_obj.folder
        if target_folder.is_trashed:
            target_folder = get_or_create_root_folder(user)

        safe_name = resolve_unique_file_name(
            user,
            target_folder,
            file_obj.original_name,
            include_uploading=False,
            exclude_id=file_obj.pk,
        )

        file_obj.folder = target_folder
        file_obj.original_name = safe_name
        file_obj.is_trashed = False
        file_obj.trashed_at = None
        file_obj.save(
            update_fields=[
                "folder",
                "original_name",
                "is_trashed",
                "trashed_at",
                "updated_at",
            ]
        )
        return file_obj

    @staticmethod
    @transaction.atomic
    def permanently_delete_file(user, *, file_id: UUID) -> None:
        file_obj = (
            FileObject.objects.select_for_update()
            .filter(owner=user, pk=file_id)
            .first()
        )
        if not file_obj:
            raise NotFound("File not found.")

        item = {
            "object_key": file_obj.object_key,
            "upload_id": file_obj.upload_id,
            "status": file_obj.status,
        }
        file_obj.delete()

        from drive.tasks import dispatch_storage_cleanup

        transaction.on_commit(lambda: dispatch_storage_cleanup([item]))

    @staticmethod
    @transaction.atomic
    def empty_trash(user) -> int:
        trashed_folders = list(
            Folder.objects.filter(
                owner=user, is_trashed=True, is_root=False
            ).values_list("id", flat=True)
        )
        all_folder_ids: set[UUID] = set()
        for fid in trashed_folders:
            if fid not in all_folder_ids:
                all_folder_ids.update(collect_descendant_folder_ids(fid, user.pk))

        files_qs = FileObject.objects.filter(owner=user).filter(
            is_trashed=True
        ) | FileObject.objects.filter(owner=user, folder_id__in=all_folder_ids)
        files_to_clean = list(
            files_qs.distinct().values("object_key", "upload_id", "status")
        )

        FileObject.objects.filter(owner=user, is_trashed=True).delete()
        if all_folder_ids:
            Folder.objects.filter(
                owner=user, id__in=all_folder_ids, is_root=False
            ).delete()

        if files_to_clean:
            from drive.tasks import dispatch_storage_cleanup

            transaction.on_commit(lambda: dispatch_storage_cleanup(files_to_clean))

        return len(files_to_clean)

    @staticmethod
    def build_download_url(user, *, file_id: UUID, inline: bool = False) -> dict:
        file_obj = FileObject.objects.filter(
            owner=user,
            pk=file_id,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        ).first()
        if not file_obj:
            raise NotFound("File not found.")

        allow_inline = bool(inline and file_obj.mime_type in SAFE_INLINE_MIME_TYPES)
        safe_content_type = (
            file_obj.mime_type if allow_inline else "application/octet-stream"
        )

        url = generate_download_url(
            file_obj.object_key,
            expires_in=900,
            download_filename=file_obj.original_name,
            inline=allow_inline,
            response_content_type=file_obj.mime_type if allow_inline else None,
        )
        return {
            "url": url,
            "filename": file_obj.original_name,
            "mime_type": safe_content_type,
            "inline": allow_inline,
            "expires_in": 900,
        }


# ------------------------------------------------------------------
# Direct-to-RustFS Single & Multipart Upload Service
# ------------------------------------------------------------------


class DriveUploadService:
    @staticmethod
    def initiate_upload(
        user,
        *,
        folder_id: str | UUID | None,
        filename: str,
        size: int,
        mime_type: str | None = None,
    ) -> dict:
        if size < 0:
            raise ValidationError({"size": "File size cannot be negative."})

        content_type = (
            mime_type or "application/octet-stream"
        ).strip() or "application/octet-stream"
        if len(content_type) > 127:
            content_type = "application/octet-stream"

        ensure_bucket_ready()

        with transaction.atomic():
            User.objects.select_for_update().get(pk=user.pk)
            folder = resolve_folder_for_user(user, folder_id, include_trashed=False)

            usage = get_storage_usage(user)
            if (
                usage["used_bytes"] + usage["pending_bytes"] + size
                > usage["quota_bytes"]
            ):
                raise ValidationError(
                    {
                        "detail": "Not enough storage space remaining in your 15 GB DropSpace quota."
                    }
                )

            unique_name = resolve_unique_file_name(
                user,
                folder,
                filename,
                include_uploading=True,
            )
            ext = extract_safe_extension(unique_name)
            object_key = generate_object_key(
                prefix=f"users/{user.pk}/files",
                extension=ext,
            )

            threshold = int(settings.DRIVE_MULTIPART_THRESHOLD_BYTES)
            is_multipart = size >= threshold

            if not is_multipart:
                file_obj = FileObject.objects.create(
                    owner=user,
                    folder=folder,
                    original_name=unique_name,
                    object_key=object_key,
                    mime_type=content_type,
                    size=size,
                    status=FileObject.Status.UPLOADING,
                )
                upload_url = generate_upload_url(
                    object_key,
                    content_type=content_type,
                    expires_in=900,
                )
                return {
                    "file_id": str(file_obj.pk),
                    "folder_id": str(folder.pk),
                    "filename": unique_name,
                    "mime_type": content_type,
                    "mode": "single",
                    "upload_url": upload_url,
                    "part_size": None,
                    "total_parts": 1,
                }

            part_size = compute_part_size(size)
            total_parts = max(1, math.ceil(size / part_size))
            upload_id = create_multipart_upload(
                object_key,
                content_type=content_type,
            )

            file_obj = FileObject.objects.create(
                owner=user,
                folder=folder,
                original_name=unique_name,
                object_key=object_key,
                mime_type=content_type,
                size=size,
                part_size=part_size,
                upload_id=upload_id,
                status=FileObject.Status.UPLOADING,
            )

            return {
                "file_id": str(file_obj.pk),
                "folder_id": str(folder.pk),
                "filename": unique_name,
                "mime_type": content_type,
                "mode": "multipart",
                "upload_id": upload_id,
                "part_size": part_size,
                "total_parts": total_parts,
            }

    @staticmethod
    def generate_part_urls(
        user,
        *,
        file_id: UUID,
        part_numbers: list[int],
    ) -> dict:
        file_obj = FileObject.objects.filter(
            owner=user,
            pk=file_id,
            status=FileObject.Status.UPLOADING,
        ).first()
        if not file_obj or not file_obj.upload_id:
            raise NotFound("Active multipart upload not found.")

        max_part = file_obj.total_parts
        urls: dict[str, str] = {}
        for part_num in part_numbers:
            if part_num < 1 or part_num > max_part:
                raise ValidationError(
                    {
                        "part_numbers": f"Part number {part_num} is out of range (1..{max_part})."
                    }
                )
            urls[str(part_num)] = generate_part_upload_url(
                object_key=file_obj.object_key,
                upload_id=file_obj.upload_id,
                part_number=part_num,
                expires_in=3600,
            )

        return {
            "file_id": str(file_obj.pk),
            "urls": urls,
        }

    @staticmethod
    def get_upload_status_and_parts(user, *, file_id: UUID) -> dict:
        file_obj = FileObject.objects.filter(owner=user, pk=file_id).first()
        if not file_obj:
            raise NotFound("Upload session not found.")

        if file_obj.status != FileObject.Status.UPLOADING:
            return {
                "file_id": str(file_obj.pk),
                "status": file_obj.status,
                "mode": "multipart" if file_obj.upload_id else "single",
                "part_size": file_obj.part_size,
                "total_parts": file_obj.total_parts,
                "uploaded_parts": [],
            }

        uploaded_parts: list[dict] = []
        if file_obj.upload_id:
            try:
                uploaded_parts = list_uploaded_parts(
                    object_key=file_obj.object_key,
                    upload_id=file_obj.upload_id,
                )
            except ObjectNotFoundError:
                file_obj.status = FileObject.Status.ABORTED
                file_obj.save(update_fields=["status", "updated_at"])
                raise NotFound("Multipart upload expired or no longer exists.")

        return {
            "file_id": str(file_obj.pk),
            "folder_id": str(file_obj.folder_id),
            "filename": file_obj.original_name,
            "size": file_obj.size,
            "status": file_obj.status,
            "mode": "multipart" if file_obj.upload_id else "single",
            "part_size": file_obj.part_size,
            "total_parts": file_obj.total_parts,
            "uploaded_parts": uploaded_parts,
        }

    @staticmethod
    def complete_upload(
        user,
        *,
        file_id: UUID,
        parts: list[dict] | None = None,
    ) -> FileObject:
        file_obj = FileObject.objects.filter(owner=user, pk=file_id).first()
        if not file_obj:
            raise NotFound("Upload session not found.")

        if file_obj.status == FileObject.Status.COMPLETED:
            return file_obj
        if file_obj.status != FileObject.Status.UPLOADING:
            raise ValidationError({"detail": "Upload session is no longer active."})

        if file_obj.upload_id:
            expected_total = file_obj.total_parts
            client_parts = parts or []
            needs_reconcile = len(client_parts) != expected_total or any(
                not p.get("ETag") for p in client_parts
            )

            if needs_reconcile:
                server_parts = list_uploaded_parts(
                    object_key=file_obj.object_key,
                    upload_id=file_obj.upload_id,
                )
                final_parts = [
                    {"PartNumber": int(p["PartNumber"]), "ETag": p["ETag"]}
                    for p in server_parts
                ]
            else:
                final_parts = sorted(
                    [
                        {"PartNumber": int(p["PartNumber"]), "ETag": str(p["ETag"])}
                        for p in client_parts
                    ],
                    key=lambda item: item["PartNumber"],
                )

            if len(final_parts) != expected_total:
                raise ValidationError(
                    {
                        "detail": (
                            f"Upload incomplete: received {len(final_parts)} of {expected_total} parts."
                        )
                    }
                )

            complete_multipart_upload(
                object_key=file_obj.object_key,
                upload_id=file_obj.upload_id,
                parts=final_parts,
            )

        try:
            meta = get_object_metadata(file_obj.object_key)
        except ObjectNotFoundError as exc:
            raise ValidationError(
                {"detail": "Uploaded file could not be found in storage."}
            ) from exc

        actual_size = int(meta.get("ContentLength", 0))

        with transaction.atomic():
            User.objects.select_for_update().get(pk=user.pk)
            locked_file = (
                FileObject.objects.select_for_update(of=("self",))
                .select_related("folder")
                .get(pk=file_obj.pk)
            )
            if locked_file.status == FileObject.Status.COMPLETED:
                return locked_file

            used_bytes = (
                FileObject.objects.filter(
                    owner=user,
                    status=FileObject.Status.COMPLETED,
                ).aggregate(total=Sum("size"))["total"]
                or 0
            )
            quota_bytes = int(settings.DRIVE_USER_QUOTA_BYTES)

            if int(used_bytes) + actual_size > quota_bytes:
                locked_file.status = FileObject.Status.ABORTED
                locked_file.upload_id = ""
                locked_file.save(update_fields=["status", "upload_id", "updated_at"])
                transaction.on_commit(
                    lambda: _safe_delete_object(locked_file.object_key)
                )
                raise ValidationError(
                    {"detail": "Storage quota exceeded. Uploaded file was discarded."}
                )

            target_folder = locked_file.folder
            if target_folder.is_trashed:
                target_folder = get_or_create_root_folder(user)

            final_name = resolve_unique_file_name(
                user,
                target_folder,
                locked_file.original_name,
                include_uploading=False,
                exclude_id=locked_file.pk,
            )

            locked_file.folder = target_folder
            locked_file.original_name = final_name
            locked_file.size = actual_size
            locked_file.upload_id = ""
            locked_file.status = FileObject.Status.COMPLETED
            locked_file.save(
                update_fields=[
                    "folder",
                    "original_name",
                    "size",
                    "upload_id",
                    "status",
                    "updated_at",
                ]
            )
            return locked_file

    @staticmethod
    def abort_upload(user, *, file_id: UUID) -> None:
        file_obj = FileObject.objects.filter(owner=user, pk=file_id).first()
        if not file_obj:
            return
        if file_obj.status == FileObject.Status.COMPLETED:
            raise ValidationError({"detail": "Completed upload cannot be aborted."})

        upload_id = file_obj.upload_id
        object_key = file_obj.object_key
        file_obj.delete()

        if upload_id:
            try:
                abort_multipart_upload(object_key=object_key, upload_id=upload_id)
            except StorageError:
                logger.warning("Failed to abort multipart upload %s", upload_id)
        else:
            _safe_delete_object(object_key)


def _safe_delete_object(object_key: str) -> None:
    try:
        delete_object(object_key)
    except StorageError:
        logger.warning("Failed to delete storage object %s", object_key)


class DrivePublicShareService:
    @staticmethod
    @transaction.atomic
    def create_link(
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
        password: str | None = None,
        expires_in: timedelta | None = None,
    ) -> ShareLink:
        if bool(shared_folder_id) == bool(shared_file_id):
            raise ValidationError("Provide either a folder or a file, not both.")

        if expires_in is not None and expires_in <= timedelta(0):
            raise ValidationError("Expiration must be a positive duration.")

        shared_folder = None
        shared_file = None

        if shared_folder_id:
            shared_folder = Folder.objects.filter(
                id=shared_folder_id,
                owner=user,
                is_trashed=False,
            ).first()
            if shared_folder is None:
                raise ValidationError("Folder not found or cannot be shared.")
        else:
            shared_file = FileObject.objects.filter(
                id=shared_file_id,
                owner=user,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
            ).first()
            if shared_file is None:
                raise ValidationError("File not found or cannot be shared.")

        raw_token, token_hash = generate_action_token()
        token_encrypted = encrypt_share_token(raw_token)
        expires_at = timezone.now() + expires_in if expires_in is not None else None
        hashed_password = make_password(password) if password else None

        shared_link = ShareLink.objects.create(
            created_by=user,
            shared_folder=shared_folder,
            shared_file=shared_file,
            token_hash=token_hash,
            token_encrypted=token_encrypted,
            password=hashed_password,
            expires_at=expires_at,
        )
        shared_link._raw_token = raw_token

        return shared_link

    @staticmethod
    def list_owner_links(
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
    ) -> list[ShareLink]:
        if shared_folder_id and shared_file_id:
            raise ValidationError("Provide either a folder or a file, not both.")

        qs = (
            ShareLink.objects.select_related(
                "created_by", "shared_folder", "shared_file"
            )
            .filter(created_by=user, revoked_at__isnull=True)
            .order_by("-created_at")
        )
        if shared_folder_id:
            qs = qs.filter(shared_folder_id=shared_folder_id)
        elif shared_file_id:
            qs = qs.filter(shared_file_id=shared_file_id)

        return [link for link in qs if link.is_active]

    @staticmethod
    def get_active_link_by_token(raw_token: str) -> ShareLink:
        token_hash = hash_action_token(raw_token)
        link = (
            ShareLink.objects.select_related(
                "created_by", "shared_folder", "shared_file"
            )
            .filter(token_hash=token_hash)
            .first()
        )
        if link is None or not link.is_active:
            raise NotFound("Share link not found or no longer active.")
        return link
