from __future__ import annotations

import hashlib
import hmac
import io
import logging
import math
import os
import re
import tempfile
import zipfile
from typing import BinaryIO, Iterator
from uuid import UUID

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.hashers import check_password, make_password
from django.core import signing
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import BooleanField, Count, Exists, OuterRef, Q, Sum, Value
from django.db.models.functions import Collate, Lower
from django.utils import timezone
from django.utils.timezone import timedelta
from rest_framework.exceptions import (
    APIException,
    NotFound,
    PermissionDenied,
    ValidationError,
)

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
    get_object_body,
    get_object_metadata,
    list_uploaded_parts,
)
from drive.crypto import encrypt_share_token
from drive.models import (
    FileObject,
    Folder,
    PendingStorageCleanup,
    ShareLink,
    UserShare,
    ZipExportJob,
)
from users.utils.action_tokens import generate_action_token, hash_action_token

logger = logging.getLogger(__name__)
User = get_user_model()


class UploadConflictError(APIException):
    status_code = 409
    default_detail = "Upload finalization is already in progress."
    default_code = "upload_conflict"


class ZipTooLargeForSyncError(APIException):
    status_code = 413
    default_detail = (
        "Folder is too large for synchronous ZIP download. "
        "Start an asynchronous ZIP export instead."
    )
    default_code = "zip_too_large"


class ZipBusyError(APIException):
    status_code = 503
    default_detail = (
        "Too many concurrent ZIP downloads are in progress. Please retry shortly."
    )
    default_code = "zip_busy"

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

PREVIEWABLE_OFFICE_EXTENSIONS = {
    # Word & Rich Documents
    "docx",
    "doc",
    "dotx",
    "dot",
    "rtf",
    "odt",
    "fodt",
    "pages",
    # Excel & Spreadsheets
    "xlsx",
    "xls",
    "xlsm",
    "xltx",
    "ods",
    "fods",
    "numbers",
    "csv",
    "tsv",
    # PowerPoint, Presentations & Visio
    "pptx",
    "ppt",
    "ppsx",
    "potx",
    "odp",
    "fodp",
    "key",
    "vsdx",
    "vsdm",
    # Email
    "eml",
    "emlx",
    "msg",
    # Markdown, Text & Diagrams
    "txt",
    "md",
    "markdown",
    "mmd",
    "mermaid",
    "puml",
    "plantuml",
    "gv",
    "svg",
    "svgz",
    # Code & Structured Config
    "js",
    "jsx",
    "ts",
    "tsx",
    "py",
    "json",
    "yaml",
    "yml",
    "toml",
    "xml",
    "html",
    "htm",
    "css",
    "scss",
    "sql",
    "sh",
    "bash",
    "go",
    "rs",
    "java",
    "c",
    "cpp",
    "h",
    "hpp",
    "cs",
    "php",
    "rb",
    "kt",
    "swift",
    "log",
    "ini",
}

PREVIEWABLE_OFFICE_MIMES = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
    "application/rtf",
    "application/vnd.oasis.opendocument.text",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
    "application/vnd.oasis.opendocument.spreadsheet",
    "text/csv",
    "text/tab-separated-values",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.ms-powerpoint",
    "application/vnd.oasis.opendocument.presentation",
    "application/vnd.visio",
    "message/rfc822",
    "text/plain",
    "text/markdown",
    "application/json",
    "application/xml",
    "text/xml",
}

ALREADY_COMPRESSED_EXTENSIONS = {
    "jpg",
    "jpeg",
    "png",
    "gif",
    "webp",
    "mp4",
    "webm",
    "mp3",
    "ogg",
    "zip",
    "rar",
    "7z",
    "gz",
    "bz2",
    "xz",
    "pdf",
    "docx",
    "xlsx",
    "pptx",
}

ZIP_CHUNK_SIZE = 1024 * 1024  # 1 MiB


def is_file_previewable(file_obj: FileObject) -> bool:
    mime = (file_obj.mime_type or "").lower()
    if mime in SAFE_INLINE_MIME_TYPES or mime in PREVIEWABLE_OFFICE_MIMES:
        return True
    ext = extract_safe_extension(file_obj.original_name).lstrip(".")
    return ext in PREVIEWABLE_OFFICE_EXTENSIONS


def _sanitize_zip_segment(name: str, fallback: str = "item") -> str:
    cleaned = re.sub(r'[\x00-\x1f\x7f\\/]+', "_", (name or "")).strip()
    if not cleaned or cleaned in {".", ".."}:
        return fallback
    return cleaned


def _deduplicate_zip_path(
    rel_path: str,
    used_lower: set[str],
    *,
    is_dir: bool = False,
) -> str:
    if rel_path.lower() not in used_lower:
        used_lower.add(rel_path.lower())
        return rel_path

    if is_dir:
        base = rel_path
        ext = ""
    else:
        parent, _, leaf = rel_path.rpartition("/")
        base_leaf, ext = split_base_and_ext(leaf)
        base = f"{parent}/{base_leaf}" if parent else base_leaf

    counter = 1
    while True:
        candidate = f"{base} ({counter}){ext}"
        if candidate.lower() not in used_lower:
            used_lower.add(candidate.lower())
            return candidate
        counter += 1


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

    qs = Folder.objects.select_related(
        "parent__parent__parent__parent"
    ).filter(owner=user, pk=folder_uuid)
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
    agg = FileObject.objects.filter(
        owner=user,
        status__in=[
            FileObject.Status.COMPLETED,
            FileObject.Status.UPLOADING,
            FileObject.Status.FINALIZING,
        ],
    ).aggregate(
        used=Sum("size", filter=Q(status=FileObject.Status.COMPLETED)),
        pending=Sum(
            "size",
            filter=Q(
                status__in=[
                    FileObject.Status.UPLOADING,
                    FileObject.Status.FINALIZING,
                ]
            ),
        ),
    )
    used_bytes = int(agg["used"] or 0)
    pending_bytes = int(agg["pending"] or 0)
    return {
        "used_bytes": used_bytes,
        "pending_bytes": pending_bytes,
        "quota_bytes": quota_bytes,
        "available_bytes": max(0, quota_bytes - used_bytes - pending_bytes),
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
        if files_to_clean:
            from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

            enqueue_storage_cleanup(files_to_clean)
            transaction.on_commit(dispatch_pending_cleanups)

        folder.delete()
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
        from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

        enqueue_storage_cleanup([item])
        file_obj.delete()
        transaction.on_commit(dispatch_pending_cleanups)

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
            from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

            enqueue_storage_cleanup(files_to_clean)
            transaction.on_commit(dispatch_pending_cleanups)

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
        expires_in = int(
            getattr(
                settings,
                "DRIVE_PRESIGNED_PREVIEW_EXPIRY"
                if allow_inline
                else "DRIVE_PRESIGNED_OWNER_DOWNLOAD_EXPIRY",
                600,
            )
        )

        url = generate_download_url(
            file_obj.object_key,
            expires_in=expires_in,
            download_filename=file_obj.original_name,
            inline=allow_inline,
            response_content_type=file_obj.mime_type if allow_inline else None,
        )
        return {
            "url": url,
            "filename": file_obj.original_name,
            "mime_type": safe_content_type,
            "inline": allow_inline,
            "expires_in": expires_in,
        }


# ------------------------------------------------------------------
# Direct-to-RustFS Single & Multipart Upload Service
# ------------------------------------------------------------------


class DriveUploadService:
    @staticmethod
    def _expected_part_length(file_obj: FileObject, part_number: int) -> int:
        if not file_obj.part_size or file_obj.part_size <= 0:
            return int(file_obj.size)
        if part_number < file_obj.total_parts:
            return int(file_obj.part_size)
        remainder = int(file_obj.size) - (file_obj.total_parts - 1) * int(
            file_obj.part_size
        )
        return max(0, remainder)

    @staticmethod
    def _normalize_etag(raw: str) -> str:
        return (raw or "").strip().strip('"').lower()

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

        threshold = int(settings.DRIVE_MULTIPART_THRESHOLD_BYTES)
        is_multipart = size >= threshold
        part_size = compute_part_size(size) if is_multipart else None
        total_parts = max(1, math.ceil(size / part_size)) if part_size else 1

        # Keep DB lock strictly around quota reservation + FileObject creation
        # (never hold row locks during RustFS network calls).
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

            file_obj = FileObject.objects.create(
                owner=user,
                folder=folder,
                original_name=unique_name,
                object_key=object_key,
                mime_type=content_type,
                size=size,
                part_size=part_size,
                upload_id="",
                status=FileObject.Status.UPLOADING,
            )

        if not is_multipart:
            try:
                upload_url = generate_upload_url(
                    object_key,
                    content_type=content_type,
                    content_length=size,
                    expires_in=900,
                )
            except StorageError:
                FileObject.objects.filter(
                    pk=file_obj.pk, status=FileObject.Status.UPLOADING
                ).delete()
                raise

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

        try:
            upload_id = create_multipart_upload(
                object_key,
                content_type=content_type,
            )
        except StorageError:
            FileObject.objects.filter(
                pk=file_obj.pk, status=FileObject.Status.UPLOADING
            ).delete()
            raise

        try:
            updated = FileObject.objects.filter(
                pk=file_obj.pk, status=FileObject.Status.UPLOADING
            ).update(upload_id=upload_id, updated_at=timezone.now())
        except Exception:
            _enqueue_and_dispatch_cleanup(
                [
                    {
                        "object_key": object_key,
                        "upload_id": upload_id,
                        "action": PendingStorageCleanup.Action.ABORT_MULTIPART,
                    }
                ]
            )
            raise

        if updated == 0:
            # Session was concurrently aborted/deleted while RustFS was creating it.
            _enqueue_and_dispatch_cleanup(
                [
                    {
                        "object_key": object_key,
                        "upload_id": upload_id,
                        "action": PendingStorageCleanup.Action.ABORT_MULTIPART,
                    }
                ]
            )
            raise ValidationError({"detail": "Upload session was canceled."})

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

    @classmethod
    def generate_part_urls(
        cls,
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
            expected_len = cls._expected_part_length(file_obj, part_num)
            urls[str(part_num)] = generate_part_upload_url(
                object_key=file_obj.object_key,
                upload_id=file_obj.upload_id,
                part_number=part_num,
                content_length=expected_len,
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
                file_obj.upload_id = ""
                file_obj.save(update_fields=["status", "upload_id", "updated_at"])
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

    @classmethod
    def complete_upload(
        cls,
        user,
        *,
        file_id: UUID,
        parts: list[dict] | None = None,
    ) -> FileObject:
        # Phase 1: short atomic transition UPLOADING -> FINALIZING
        with transaction.atomic():
            file_obj = (
                FileObject.objects.select_for_update()
                .filter(owner=user, pk=file_id)
                .first()
            )
            if not file_obj:
                raise NotFound("Upload session not found.")
            if file_obj.status == FileObject.Status.COMPLETED:
                return file_obj
            if file_obj.status == FileObject.Status.FINALIZING:
                raise UploadConflictError()
            if file_obj.status != FileObject.Status.UPLOADING:
                raise ValidationError({"detail": "Upload session is no longer active."})

            file_obj.status = FileObject.Status.FINALIZING
            file_obj.save(update_fields=["status", "updated_at"])

            object_key = file_obj.object_key
            upload_id = file_obj.upload_id
            declared_size = int(file_obj.size)
            expected_total = file_obj.total_parts

        def _revert_to_uploading() -> None:
            FileObject.objects.filter(
                pk=file_obj.pk, status=FileObject.Status.FINALIZING
            ).update(status=FileObject.Status.UPLOADING, updated_at=timezone.now())

        # Phase 2: validate & finalize in RustFS outside DB locks
        try:
            if upload_id:
                client_parts = parts or []
                client_etag_map: dict[int, str] = {}
                if client_parts:
                    seen_nums: set[int] = set()
                    for item in client_parts:
                        pnum = int(item["PartNumber"])
                        if pnum < 1 or pnum > expected_total:
                            raise ValidationError(
                                {
                                    "parts": (
                                        f"Part number {pnum} is out of range (1..{expected_total})."
                                    )
                                }
                            )
                        if pnum in seen_nums:
                            raise ValidationError(
                                {"parts": f"Duplicate part number {pnum}."}
                            )
                        seen_nums.add(pnum)
                        raw_etag = str(item.get("ETag") or "").strip()
                        if raw_etag:
                            client_etag_map[pnum] = cls._normalize_etag(raw_etag)

                # Always consult RustFS as the source of truth for uploaded parts
                server_parts = list_uploaded_parts(
                    object_key=object_key,
                    upload_id=upload_id,
                )
                server_by_num = {int(p["PartNumber"]): p for p in server_parts}
                expected_nums = set(range(1, expected_total + 1))

                if set(server_by_num.keys()) != expected_nums:
                    raise ValidationError(
                        {
                            "detail": (
                                f"Upload incomplete: received {len(server_by_num)} "
                                f"of {expected_total} expected parts."
                            )
                        }
                    )

                final_parts: list[dict] = []
                total_server_size = 0
                for pnum in range(1, expected_total + 1):
                    sp = server_by_num[pnum]
                    server_etag = cls._normalize_etag(str(sp.get("ETag") or ""))
                    if not server_etag:
                        raise ValidationError(
                            {"detail": f"Part {pnum} is missing an ETag in storage."}
                        )
                    if pnum in client_etag_map and client_etag_map[pnum] != server_etag:
                        raise ValidationError(
                            {"parts": f"ETag mismatch for part {pnum}."}
                        )
                    part_len = int(sp.get("Size") or 0)
                    expected_len = cls._expected_part_length(file_obj, pnum)
                    if part_len > 0 and expected_len > 0 and part_len != expected_len:
                        raise ValidationError(
                            {
                                "detail": (
                                    f"Part {pnum} size mismatch: expected {expected_len} "
                                    f"bytes, got {part_len} bytes."
                                )
                            }
                        )
                    total_server_size += part_len
                    final_parts.append({"PartNumber": pnum, "ETag": sp["ETag"]})

                if declared_size > 0 and total_server_size > 0 and total_server_size != declared_size:
                    raise ValidationError(
                        {
                            "detail": (
                                f"Uploaded multipart size ({total_server_size}) does not "
                                f"match declared size ({declared_size})."
                            )
                        }
                    )

                complete_multipart_upload(
                    object_key=object_key,
                    upload_id=upload_id,
                    parts=final_parts,
                )

            try:
                meta = get_object_metadata(object_key)
            except ObjectNotFoundError as exc:
                raise ValidationError(
                    {"detail": "Uploaded file could not be found in storage."}
                ) from exc

            actual_size = int(meta.get("ContentLength", 0))
        except Exception:
            _revert_to_uploading()
            raise

        # Phase 3: short atomic quota enforcement + completion.
        # IMPORTANT: Do NOT raise inside transaction.atomic() when rejecting,
        # otherwise the ABORTED status and PendingStorageCleanup row would roll back.
        rejection_error: str | None = None
        completed_file: FileObject | None = None

        with transaction.atomic():
            User.objects.select_for_update().get(pk=user.pk)
            locked_file = (
                FileObject.objects.select_for_update(of=("self",))
                .select_related("folder")
                .get(pk=file_obj.pk)
            )
            if locked_file.status == FileObject.Status.COMPLETED:
                return locked_file

            agg = (
                FileObject.objects.filter(
                    owner=user,
                    status__in=[
                        FileObject.Status.COMPLETED,
                        FileObject.Status.UPLOADING,
                        FileObject.Status.FINALIZING,
                    ],
                )
                .exclude(pk=locked_file.pk)
                .aggregate(
                    used=Sum("size", filter=Q(status=FileObject.Status.COMPLETED)),
                    other_pending=Sum(
                        "size",
                        filter=Q(
                            status__in=[
                                FileObject.Status.UPLOADING,
                                FileObject.Status.FINALIZING,
                            ]
                        ),
                    ),
                )
            )
            used_bytes = int(agg["used"] or 0)
            other_pending_bytes = int(agg["other_pending"] or 0)
            quota_bytes = int(settings.DRIVE_USER_QUOTA_BYTES)

            if used_bytes + other_pending_bytes + actual_size > quota_bytes:
                rejection_error = (
                    "Storage quota exceeded. Uploaded file was discarded."
                )

            if rejection_error:
                locked_file.status = FileObject.Status.ABORTED
                locked_file.upload_id = ""
                locked_file.save(update_fields=["status", "upload_id", "updated_at"])
                from drive.tasks import (
                    dispatch_pending_cleanups,
                    enqueue_storage_cleanup,
                )

                enqueue_storage_cleanup(
                    [
                        {
                            "object_key": locked_file.object_key,
                            "action": PendingStorageCleanup.Action.DELETE_OBJECT,
                        }
                    ]
                )
                transaction.on_commit(dispatch_pending_cleanups)
            else:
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
                completed_file = locked_file

        if rejection_error:
            raise ValidationError({"detail": rejection_error})

        return completed_file

    @staticmethod
    def abort_upload(user, *, file_id: UUID) -> None:
        with transaction.atomic():
            file_obj = (
                FileObject.objects.select_for_update()
                .filter(owner=user, pk=file_id)
                .first()
            )
            if not file_obj:
                return
            if file_obj.status == FileObject.Status.COMPLETED:
                raise ValidationError({"detail": "Completed upload cannot be aborted."})
            if file_obj.status == FileObject.Status.FINALIZING:
                raise UploadConflictError(
                    "Upload is currently finalizing and cannot be aborted."
                )

            item = {
                "object_key": file_obj.object_key,
                "upload_id": file_obj.upload_id,
                "status": file_obj.status,
            }
            from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

            enqueue_storage_cleanup([item])
            file_obj.delete()
            transaction.on_commit(dispatch_pending_cleanups)


def _enqueue_and_dispatch_cleanup(items: list[dict]) -> None:
    from drive.tasks import dispatch_pending_cleanups, enqueue_storage_cleanup

    enqueue_storage_cleanup(items)
    dispatch_pending_cleanups()


def _safe_delete_object(object_key: str) -> None:
    try:
        delete_object(object_key)
    except StorageError:
        logger.warning("Failed to delete storage object %s; enqueueing retry.", object_key)
        _enqueue_and_dispatch_cleanup(
            [
                {
                    "object_key": object_key,
                    "action": PendingStorageCleanup.Action.DELETE_OBJECT,
                }
            ]
        )


class DrivePublicShareService:
    UNLOCK_TOKEN_SALT = "dropspace-public-share-unlock"
    UNLOCK_TOKEN_MAX_AGE = 3600

    @staticmethod
    @transaction.atomic
    def create_link(
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
        password: str | None = None,
        expires_in: timedelta | None = None,
        allow_download: bool = True,
    ) -> ShareLink:
        if bool(shared_folder_id) == bool(shared_file_id):
            raise ValidationError("Provide either a folder or a file, not both.")

        if expires_in is not None and expires_in <= timedelta(0):
            raise ValidationError("Expiration must be a positive duration.")

        shared_folder = None
        shared_file = None

        if shared_folder_id:
            shared_folder = (
                Folder.objects.select_related("parent__parent__parent__parent")
                .filter(
                    id=shared_folder_id,
                    owner=user,
                    is_trashed=False,
                )
                .first()
            )
            if shared_folder is None:
                raise ValidationError("Folder not found or cannot be shared.")
            if shared_folder.is_root:
                raise ValidationError(
                    "The root 'My Drive' folder cannot be shared."
                )
            if _has_trashed_ancestor(shared_folder, user.pk):
                raise ValidationError("Folder not found or cannot be shared.")
        else:
            shared_file = (
                FileObject.objects.select_related("folder__parent__parent__parent")
                .filter(
                    id=shared_file_id,
                    owner=user,
                    status=FileObject.Status.COMPLETED,
                    is_trashed=False,
                )
                .first()
            )
            if shared_file is None or _has_trashed_ancestor(shared_file.folder, user.pk):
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
            allow_download=allow_download,
        )
        shared_link._raw_token = raw_token

        return shared_link

    @staticmethod
    def _owner_link_status_filters(now) -> dict[str, Q]:
        not_revoked = Q(revoked_at__isnull=True)
        target_missing = Q(shared_folder__isnull=True, shared_file__isnull=True)
        target_trashed = Q(shared_folder__is_trashed=True) | Q(
            shared_file__is_trashed=True
        )
        is_trashed = target_missing | target_trashed
        is_expired = Q(expires_at__isnull=False, expires_at__lte=now)

        return {
            "revoked": Q(revoked_at__isnull=False),
            "trashed": not_revoked & is_trashed,
            "expired": not_revoked & ~is_trashed & is_expired,
            "active": not_revoked & ~is_trashed & ~is_expired,
        }

    @classmethod
    def get_owner_links_queryset(
        cls,
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
        include_inactive: bool = False,
        status_filter: str | None = None,
        search_query: str | None = None,
    ):
        if shared_folder_id and shared_file_id:
            raise ValidationError("Provide either a folder or a file, not both.")

        qs = ShareLink.objects.select_related(
            "created_by", "shared_folder", "shared_file"
        ).filter(created_by=user)

        if shared_folder_id:
            qs = qs.filter(shared_folder_id=shared_folder_id)
        elif shared_file_id:
            qs = qs.filter(shared_file_id=shared_file_id)

        filters = cls._owner_link_status_filters(timezone.now())

        normalized_status = (status_filter or "").strip().lower()
        if normalized_status and normalized_status != "all":
            if normalized_status not in filters:
                raise ValidationError(
                    {
                        "status": (
                            "Must be one of: all, active, expired, revoked, trashed."
                        )
                    }
                )
            if not include_inactive and normalized_status != "active":
                return qs.none()
            qs = qs.filter(filters[normalized_status])
        elif not include_inactive:
            qs = qs.filter(filters["active"])

        q = (search_query or "").strip()
        if q:
            qs = qs.filter(
                Q(shared_folder__name__icontains=q)
                | Q(shared_file__original_name__icontains=q)
            )

        return qs.order_by("-created_at", "-id")

    @classmethod
    def get_owner_links_summary(cls, user) -> dict[str, int]:
        filters = cls._owner_link_status_filters(timezone.now())
        agg = ShareLink.objects.filter(created_by=user).aggregate(
            all=Count("id"),
            active=Count("id", filter=filters["active"]),
            expired=Count("id", filter=filters["expired"]),
            revoked=Count("id", filter=filters["revoked"]),
            trashed=Count("id", filter=filters["trashed"]),
            password_protected=Count(
                "id",
                filter=Q(password__isnull=False) & ~Q(password=""),
            ),
        )
        return {k: int(v or 0) for k, v in agg.items()}

    @classmethod
    def list_owner_links(
        cls,
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
        include_inactive: bool = False,
    ) -> list[ShareLink]:
        return list(
            cls.get_owner_links_queryset(
                user,
                shared_folder_id=shared_folder_id,
                shared_file_id=shared_file_id,
                include_inactive=include_inactive,
            )
        )

    @staticmethod
    @transaction.atomic
    def update_owner_link(
        user,
        *,
        link_id: UUID,
        allow_download: bool | None = None,
        update_password: bool = False,
        password: str | None = None,
        update_expires: bool = False,
        expires_in: timedelta | None = None,
    ) -> ShareLink:
        link = (
            ShareLink.objects.select_for_update(of=("self",))
            .select_related("created_by", "shared_folder", "shared_file")
            .filter(created_by=user, pk=link_id)
            .first()
        )
        if link is None:
            raise NotFound("Share link not found.")
        if link.revoked_at is not None:
            raise ValidationError({"detail": "Revoked share links cannot be updated."})

        update_fields: list[str] = []
        if allow_download is not None:
            link.allow_download = allow_download
            update_fields.append("allow_download")

        if update_password:
            link.password = make_password(password) if password else None
            update_fields.append("password")

        if update_expires:
            if expires_in is not None and expires_in <= timedelta(0):
                raise ValidationError("Expiration must be a positive duration.")
            link.expires_at = (
                timezone.now() + expires_in if expires_in is not None else None
            )
            update_fields.append("expires_at")

        if update_fields:
            link.save(update_fields=update_fields)
        return link

    @staticmethod
    @transaction.atomic
    def revoke_owner_link(user, *, link_id: UUID) -> ShareLink:
        link = (
            ShareLink.objects.select_for_update(of=("self",))
            .select_related("created_by", "shared_folder", "shared_file")
            .filter(created_by=user, pk=link_id)
            .first()
        )
        if link is None:
            raise NotFound("Share link not found.")
        if link.revoked_at is None:
            link.revoked_at = timezone.now()
            link.save(update_fields=["revoked_at"])
        return link

    @staticmethod
    @transaction.atomic
    def delete_owner_link(user, *, link_id: UUID) -> None:
        link = (
            ShareLink.objects.select_for_update()
            .filter(created_by=user, pk=link_id)
            .first()
        )
        if link is None:
            raise NotFound("Share link not found.")
        link.delete()

    @staticmethod
    def get_active_link_by_token(raw_token: str) -> ShareLink:
        token_hash = hash_action_token(raw_token)
        link = (
            ShareLink.objects.select_related(
                "created_by",
                "shared_folder__parent__parent__parent",
                "shared_file__folder__parent__parent__parent",
            )
            .filter(token_hash=token_hash)
            .first()
        )
        if link is None or not link.is_active:
            raise NotFound("Share link not found or no longer active.")
        if link.shared_folder_id:
            if link.shared_folder.is_root or _has_trashed_ancestor(
                link.shared_folder, link.created_by_id
            ):
                raise NotFound("Share link not found or no longer active.")
        elif link.shared_file_id:
            if (
                link.shared_file.status != FileObject.Status.COMPLETED
                or _has_trashed_ancestor(link.shared_file.folder, link.created_by_id)
            ):
                raise NotFound("Share link not found or no longer active.")
        return link

    @staticmethod
    def _password_state_digest(shared_link: ShareLink) -> str:
        raw = f"{shared_link.pk}:{shared_link.password or ''}".encode("utf-8")
        return hashlib.sha256(raw).hexdigest()

    @classmethod
    def create_unlock_token(cls, shared_link: ShareLink) -> str:
        return signing.dumps(
            {
                "link_id": str(shared_link.pk),
                "pw_sig": cls._password_state_digest(shared_link),
            },
            salt=cls.UNLOCK_TOKEN_SALT,
        )

    @classmethod
    def is_unlocked(
        cls,
        shared_link: ShareLink,
        unlock_token: str | None,
    ) -> bool:
        if not shared_link.is_password_protected:
            return True
        if not unlock_token:
            return False
        try:
            payload = signing.loads(
                unlock_token,
                salt=cls.UNLOCK_TOKEN_SALT,
                max_age=cls.UNLOCK_TOKEN_MAX_AGE,
            )
        except (signing.BadSignature, signing.SignatureExpired):
            return False
        sig = payload.get("pw_sig")
        if not isinstance(sig, str):
            return False
        return (
            payload.get("link_id") == str(shared_link.pk)
            and hmac.compare_digest(sig, cls._password_state_digest(shared_link))
        )

    @classmethod
    def verify_password(cls, shared_link: ShareLink, raw_password: str) -> str:
        if not shared_link.is_password_protected:
            return cls.create_unlock_token(shared_link)
        if not check_password(raw_password, shared_link.password):
            raise PermissionDenied("Incorrect password.")
        return cls.create_unlock_token(shared_link)

    @classmethod
    def require_unlocked(
        cls,
        shared_link: ShareLink,
        unlock_token: str | None,
    ) -> None:
        if not cls.is_unlocked(shared_link, unlock_token):
            raise PermissionDenied(
                {
                    "detail": "Password required to access this shared item.",
                    "code": "password_required",
                }
            )

    @staticmethod
    def _collect_active_descendant_folders(root_folder: Folder) -> dict[UUID, Folder]:
        active: dict[UUID, Folder] = {root_folder.pk: root_folder}
        frontier: list[UUID] = [root_folder.pk]

        while frontier:
            children = list(
                Folder.objects.filter(
                    owner_id=root_folder.owner_id,
                    parent_id__in=frontier,
                    is_trashed=False,
                ).order_by("name")
            )
            next_frontier: list[UUID] = []
            for child in children:
                if child.pk not in active:
                    active[child.pk] = child
                    next_frontier.append(child.pk)
            frontier = next_frontier

        return active

    @classmethod
    def resolve_shared_folder(
        cls,
        shared_link: ShareLink,
        folder_id: str | UUID | None = None,
    ) -> Folder:
        if not shared_link.shared_folder_id:
            raise NotFound("This share link does not reference a folder.")
        root_folder = shared_link.shared_folder
        if not folder_id:
            return root_folder
        try:
            target_uuid = UUID(str(folder_id))
        except (ValueError, TypeError) as exc:
            raise NotFound("Folder not found.") from exc
        if target_uuid == root_folder.pk:
            return root_folder

        # O(depth) upward ancestor walk — avoids loading the full subtree
        target = (
            Folder.objects.select_related("parent__parent__parent__parent")
            .filter(
                pk=target_uuid,
                owner_id=shared_link.created_by_id,
                is_trashed=False,
            )
            .first()
        )
        if target is None:
            raise NotFound("Folder not found.")

        node: Folder | None = target
        seen: set[UUID] = set()
        steps = 0
        while node is not None and steps <= MAX_FOLDER_DEPTH + 1:
            if (
                node.pk in seen
                or node.is_trashed
                or node.owner_id != shared_link.created_by_id
            ):
                raise NotFound("Folder not found.")
            seen.add(node.pk)
            if node.pk == root_folder.pk:
                return target
            node = node.parent
            steps += 1

        raise NotFound("Folder not found.")

    @staticmethod
    def get_shared_breadcrumbs(
        root_folder: Folder,
        current_folder: Folder,
    ) -> list[dict]:
        crumbs: list[dict] = []
        node: Folder | None = current_folder
        seen: set[UUID] = set()

        while node is not None and node.pk not in seen:
            seen.add(node.pk)
            crumbs.append(
                {
                    "id": str(node.pk),
                    "name": node.name,
                    "is_root": node.pk == root_folder.pk,
                }
            )
            if node.pk == root_folder.pk:
                break
            node = node.parent

        crumbs.reverse()
        return crumbs

    @classmethod
    def resolve_shared_file(
        cls,
        shared_link: ShareLink,
        file_id: str | UUID | None = None,
    ) -> FileObject:
        if shared_link.shared_file_id:
            if file_id is not None and str(file_id) != "":
                try:
                    requested_uuid = UUID(str(file_id))
                except (ValueError, TypeError) as exc:
                    raise NotFound("File not found.") from exc
                if requested_uuid != shared_link.shared_file_id:
                    raise NotFound("File not found.")
            file_obj = shared_link.shared_file
            if (
                file_obj.is_trashed
                or file_obj.status != FileObject.Status.COMPLETED
            ):
                raise NotFound("File not found.")
            return file_obj

        if not shared_link.shared_folder_id:
            raise NotFound("File not found.")
        if not file_id:
            raise NotFound("File not found.")
        try:
            file_uuid = UUID(str(file_id))
        except (ValueError, TypeError) as exc:
            raise NotFound("File not found.") from exc

        file_obj = (
            FileObject.objects.select_related("folder")
            .filter(
                pk=file_uuid,
                owner_id=shared_link.created_by_id,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
            )
            .first()
        )
        if file_obj is None:
            raise NotFound("File not found.")
        cls.resolve_shared_folder(shared_link, file_obj.folder_id)
        return file_obj

    @classmethod
    def build_public_preview_url(
        cls,
        shared_link: ShareLink,
        *,
        file_id: str | UUID | None = None,
        inline: bool = True,
    ) -> dict:
        file_obj = cls.resolve_shared_file(shared_link, file_id)
        if not shared_link.allow_download and not is_file_previewable(file_obj):
            raise PermissionDenied(
                "This file cannot be previewed and downloads are disabled for this share link."
            )

        allow_inline = bool(inline and file_obj.mime_type in SAFE_INLINE_MIME_TYPES)
        safe_content_type = (
            file_obj.mime_type if allow_inline else "application/octet-stream"
        )
        expires_in = int(getattr(settings, "DRIVE_PRESIGNED_PREVIEW_EXPIRY", 180))
        url = generate_download_url(
            file_obj.object_key,
            expires_in=expires_in,
            download_filename=file_obj.original_name,
            inline=allow_inline,
            response_content_type=file_obj.mime_type if allow_inline else None,
        )
        return {
            "url": url,
            "filename": file_obj.original_name,
            "mime_type": safe_content_type,
            "inline": allow_inline,
            "expires_in": expires_in,
        }

    @classmethod
    def build_public_file_download_url(
        cls,
        shared_link: ShareLink,
        *,
        file_id: str | UUID | None = None,
    ) -> dict:
        if not shared_link.allow_download:
            raise PermissionDenied("Downloads are disabled for this share link.")

        file_obj = cls.resolve_shared_file(shared_link, file_id)
        expires_in = int(getattr(settings, "DRIVE_PRESIGNED_SHARE_DOWNLOAD_EXPIRY", 300))
        url = generate_download_url(
            file_obj.object_key,
            expires_in=expires_in,
            download_filename=file_obj.original_name,
            inline=False,
            response_content_type=None,
        )
        return {
            "url": url,
            "filename": file_obj.original_name,
            "mime_type": "application/octet-stream",
            "inline": False,
            "expires_in": expires_in,
        }

    @classmethod
    def build_shared_folder_zip_stream(
        cls,
        shared_link: ShareLink,
        *,
        folder_id: str | UUID | None = None,
    ) -> tuple[Iterator[bytes], str]:
        if not shared_link.allow_download:
            raise PermissionDenied("Downloads are disabled for this share link.")

        target_folder = cls.resolve_shared_folder(shared_link, folder_id)
        return _prepare_folder_zip_stream(target_folder)

    @classmethod
    def build_shared_folder_zip(
        cls,
        shared_link: ShareLink,
        *,
        folder_id: str | UUID | None = None,
    ) -> tuple[BinaryIO, str, int]:
        if not shared_link.allow_download:
            raise PermissionDenied("Downloads are disabled for this share link.")

        target_folder = cls.resolve_shared_folder(shared_link, folder_id)
        return _build_folder_zip_temp_file(target_folder)

    @classmethod
    def create_zip_export_job(
        cls,
        shared_link: ShareLink,
        *,
        folder_id: str | UUID | None = None,
    ) -> ZipExportJob:
        if not shared_link.allow_download:
            raise PermissionDenied("Downloads are disabled for this share link.")
        target_folder = cls.resolve_shared_folder(shared_link, folder_id)
        _validate_folder_zip_size(
            target_folder,
            max_bytes=int(getattr(settings, "DRIVE_MAX_ZIP_DOWNLOAD_BYTES", 500 * 1024 * 1024)),
        )
        job = ZipExportJob.objects.create(
            folder=target_folder,
            share_link=shared_link,
            status=ZipExportJob.Status.PENDING,
        )
        from drive.tasks import generate_zip_export_task

        generate_zip_export_task.delay(str(job.pk))
        return job


# ------------------------------------------------------------------
# Shared Helpers for User & Public Sharing
# ------------------------------------------------------------------


def _collect_active_descendant_folders(root_folder: Folder) -> dict[UUID, Folder]:
    active: dict[UUID, Folder] = {root_folder.pk: root_folder}
    frontier: list[UUID] = [root_folder.pk]

    while frontier:
        children = list(
            Folder.objects.filter(
                owner_id=root_folder.owner_id,
                parent_id__in=frontier,
                is_trashed=False,
            ).order_by("name")
        )
        next_frontier: list[UUID] = []
        for child in children:
            if child.pk not in active:
                active[child.pk] = child
                next_frontier.append(child.pk)
        frontier = next_frontier

    return active


class _UnseekableStreamBuffer(io.RawIOBase):
    """Lightweight streaming sink so zipfile.ZipFile can emit bytes chunk-by-chunk."""

    def __init__(self):
        self._buf = bytearray()
        self._pos = 0

    def writable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._pos

    def write(self, b) -> int:
        data = bytes(b)
        self._buf.extend(data)
        self._pos += len(data)
        return len(data)

    def drain(self) -> bytes:
        if not self._buf:
            return b""
        out = bytes(self._buf)
        self._buf.clear()
        return out


_SYNC_ZIP_COUNTER_KEY = "dropspace:sync_zip_active"


def _acquire_sync_zip_slot() -> bool:
    max_slots = max(1, int(getattr(settings, "DRIVE_MAX_CONCURRENT_SYNC_ZIPS", 4)))
    cache.add(_SYNC_ZIP_COUNTER_KEY, 0, timeout=300)
    try:
        current = cache.incr(_SYNC_ZIP_COUNTER_KEY)
    except ValueError:
        cache.set(_SYNC_ZIP_COUNTER_KEY, 1, timeout=300)
        return True
    if current > max_slots:
        try:
            cache.decr(_SYNC_ZIP_COUNTER_KEY)
        except ValueError:
            pass
        return False
    return True


def _release_sync_zip_slot() -> None:
    try:
        remaining = cache.decr(_SYNC_ZIP_COUNTER_KEY)
        if remaining < 0:
            cache.set(_SYNC_ZIP_COUNTER_KEY, 0, timeout=300)
    except ValueError:
        pass


def _build_zip_plan(
    target_folder: Folder,
) -> tuple[str, list[str], list[tuple[FileObject, str]]]:
    active_folders = _collect_active_descendant_folders(target_folder)
    folder_ids = list(active_folders.keys())

    files = list(
        FileObject.objects.filter(
            owner_id=target_folder.owner_id,
            folder_id__in=folder_ids,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        ).order_by("folder_id", "original_name")
    )

    root_segment = _sanitize_zip_segment(target_folder.name, fallback="folder")
    folder_rel_paths: dict[UUID, str] = {target_folder.pk: root_segment}
    used_dir_paths: set[str] = {root_segment.lower()}

    for fid, folder_obj in active_folders.items():
        if fid == target_folder.pk:
            continue
        parent_path = folder_rel_paths.get(folder_obj.parent_id, root_segment)
        seg = _sanitize_zip_segment(folder_obj.name, fallback="folder")
        rel_dir = _deduplicate_zip_path(
            f"{parent_path}/{seg}",
            used_dir_paths,
            is_dir=True,
        )
        folder_rel_paths[fid] = rel_dir

    non_empty_folder_ids: set[UUID] = set()
    for f in files:
        curr_id: UUID | None = f.folder_id
        while curr_id is not None and curr_id not in non_empty_folder_ids:
            non_empty_folder_ids.add(curr_id)
            if curr_id == target_folder.pk:
                break
            curr_folder = active_folders.get(curr_id)
            curr_id = curr_folder.parent_id if curr_folder else None

    empty_dirs = [
        f"{rel_dir}/"
        for fid, rel_dir in folder_rel_paths.items()
        if fid not in non_empty_folder_ids
    ]

    used_file_paths: set[str] = set()
    file_entries: list[tuple[FileObject, str]] = []
    for file_obj in files:
        dir_path = folder_rel_paths.get(file_obj.folder_id, root_segment)
        leaf = _sanitize_zip_segment(file_obj.original_name, fallback="file")
        arcname = _deduplicate_zip_path(
            f"{dir_path}/{leaf}",
            used_file_paths,
            is_dir=False,
        )
        file_entries.append((file_obj, arcname))

    return root_segment, empty_dirs, file_entries


def _validate_folder_zip_size(target_folder: Folder, *, max_bytes: int) -> int:
    active_folders = _collect_active_descendant_folders(target_folder)
    total_bytes = int(
        FileObject.objects.filter(
            owner_id=target_folder.owner_id,
            folder_id__in=list(active_folders.keys()),
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        ).aggregate(total=Sum("size"))["total"]
        or 0
    )
    if total_bytes > max_bytes:
        raise ValidationError(
            {
                "detail": (
                    "Folder exceeds the maximum size for ZIP download. "
                    "Please download files individually."
                )
            }
        )
    return total_bytes


def _prepare_folder_zip_stream(target_folder: Folder) -> tuple[Iterator[bytes], str]:
    root_segment, empty_dirs, file_entries = _build_zip_plan(target_folder)
    max_total = int(getattr(settings, "DRIVE_MAX_ZIP_DOWNLOAD_BYTES", 500 * 1024 * 1024))
    sync_max = int(getattr(settings, "DRIVE_SYNC_ZIP_MAX_BYTES", 50 * 1024 * 1024))
    total_bytes = sum(int(f.size or 0) for f, _ in file_entries)
    if total_bytes > max_total:
        raise ValidationError(
            {
                "detail": (
                    "Folder exceeds the maximum size for ZIP download. "
                    "Please download files individually."
                )
            }
        )
    if total_bytes > sync_max:
        raise ZipTooLargeForSyncError()

    if not _acquire_sync_zip_slot():
        raise ZipBusyError()

    def _generator() -> Iterator[bytes]:
        buf = _UnseekableStreamBuffer()
        try:
            with zipfile.ZipFile(buf, mode="w", allowZip64=True) as zf:
                for dir_entry in empty_dirs:
                    zf.writestr(dir_entry, b"")
                    chunk = buf.drain()
                    if chunk:
                        yield chunk

                for file_obj, arcname in file_entries:
                    ext = extract_safe_extension(file_obj.original_name).lstrip(".")
                    compress_type = (
                        zipfile.ZIP_STORED
                        if ext in ALREADY_COMPRESSED_EXTENSIONS
                        else zipfile.ZIP_DEFLATED
                    )
                    zinfo = zipfile.ZipInfo(filename=arcname)
                    zinfo.compress_type = compress_type
                    body = get_object_body(file_obj.object_key)
                    try:
                        with zf.open(zinfo, mode="w", force_zip64=True) as dest:
                            while True:
                                raw = body.read(ZIP_CHUNK_SIZE)
                                if not raw:
                                    break
                                dest.write(raw)
                                flushed = buf.drain()
                                if flushed:
                                    yield flushed
                    finally:
                        close_fn = getattr(body, "close", None)
                        if callable(close_fn):
                            close_fn()
                    flushed = buf.drain()
                    if flushed:
                        yield flushed

            tail = buf.drain()
            if tail:
                yield tail
        finally:
            _release_sync_zip_slot()

    return _generator(), f"{root_segment}.zip"


def _build_folder_zip_temp_file(target_folder: Folder) -> tuple[BinaryIO, str, int]:
    root_segment, empty_dirs, file_entries = _build_zip_plan(target_folder)
    max_zip_bytes = int(
        getattr(settings, "DRIVE_MAX_ZIP_DOWNLOAD_BYTES", 500 * 1024 * 1024)
    )
    total_bytes = sum(int(f.size or 0) for f, _ in file_entries)
    if total_bytes > max_zip_bytes:
        raise ValidationError(
            {
                "detail": (
                    "Folder exceeds the maximum size for ZIP download. "
                    "Please download files individually."
                )
            }
        )

    tmp = tempfile.TemporaryFile()
    try:
        with zipfile.ZipFile(tmp, mode="w", allowZip64=True) as zf:
            for dir_entry in empty_dirs:
                zf.writestr(dir_entry, b"")

            for file_obj, arcname in file_entries:
                ext = extract_safe_extension(file_obj.original_name).lstrip(".")
                compress_type = (
                    zipfile.ZIP_STORED
                    if ext in ALREADY_COMPRESSED_EXTENSIONS
                    else zipfile.ZIP_DEFLATED
                )
                zinfo = zipfile.ZipInfo(filename=arcname)
                zinfo.compress_type = compress_type
                body = get_object_body(file_obj.object_key)
                try:
                    with zf.open(zinfo, mode="w") as dest:
                        while True:
                            chunk = body.read(ZIP_CHUNK_SIZE)
                            if not chunk:
                                break
                            dest.write(chunk)
                finally:
                    close_fn = getattr(body, "close", None)
                    if callable(close_fn):
                        close_fn()

        size = tmp.tell()
        tmp.seek(0)
        return tmp, f"{root_segment}.zip", size
    except Exception:
        tmp.close()
        raise


def _build_folder_zip_stream(target_folder: Folder) -> tuple[BinaryIO, str, int]:
    return _build_folder_zip_temp_file(target_folder)


def _has_trashed_ancestor(folder: Folder | None, owner_id: int) -> bool:
    current = folder
    seen: set[UUID] = set()
    steps = 0
    while current is not None and steps <= MAX_FOLDER_DEPTH + 1:
        if current.pk in seen:
            return True
        seen.add(current.pk)
        if current.is_trashed or current.owner_id != owner_id:
            return True
        if current.parent_id is None:
            return False
        current = current.parent
        steps += 1
    return False


# ------------------------------------------------------------------
# User-to-User Sharing Service (Permission-based, zero duplication)
# ------------------------------------------------------------------


class DriveUserShareService:
    MAX_RECIPIENTS_PER_REQUEST = 25

    @staticmethod
    def _owner_share_status_filters(now) -> dict[str, Q]:
        not_revoked = Q(revoked_at__isnull=True)
        target_missing = Q(shared_folder__isnull=True, shared_file__isnull=True)
        target_trashed = Q(shared_folder__is_trashed=True) | Q(
            shared_file__is_trashed=True
        )
        is_trashed = target_missing | target_trashed
        is_expired = Q(expires_at__isnull=False, expires_at__lte=now)

        return {
            "revoked": Q(revoked_at__isnull=False),
            "trashed": not_revoked & is_trashed,
            "expired": not_revoked & ~is_trashed & is_expired,
            "active": not_revoked & ~is_trashed & ~is_expired,
        }

    @staticmethod
    def search_users_for_sharing(
        user,
        *,
        query: str,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
    ):
        if shared_folder_id and shared_file_id:
            raise ValidationError("Provide either a folder ID or a file ID, not both.")

        q = (query or "").strip()
        if len(q) < 2:
            return User.objects.none()

        # Query using Collate(Lower(...), "C") prefix matching so PostgreSQL can
        # directly use the user_*_lower_pat_idx B-tree indexes.
        q_lower = q.lower()
        match_q = (
            Q(_u_key__startswith=q_lower)
            | Q(_fn_key__startswith=q_lower)
            | Q(_ln_key__startswith=q_lower)
            | Q(_em_key=q_lower)
        )
        if "@" in q_lower:
            match_q |= Q(_em_key__startswith=q_lower)

        qs = (
            User.objects.filter(is_active=True, is_verified=True)
            .exclude(pk=user.pk)
            .annotate(
                _u_key=Collate(Lower("username"), "C"),
                _fn_key=Collate(Lower("first_name"), "C"),
                _ln_key=Collate(Lower("last_name"), "C"),
                _em_key=Collate(Lower("email"), "C"),
            )
            .filter(match_q)
            .only(
                "id",
                "username",
                "email",
                "first_name",
                "last_name",
                "profile_picture_key",
            )
        )

        now = timezone.now()
        has_active_expr = Value(False, output_field=BooleanField())

        if shared_folder_id and Folder.objects.filter(
            pk=shared_folder_id, owner=user
        ).exists():
            has_active_expr = Exists(
                UserShare.objects.filter(
                    owner=user,
                    recipient=OuterRef("pk"),
                    shared_folder_id=shared_folder_id,
                    revoked_at__isnull=True,
                ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))
            )
        elif shared_file_id and FileObject.objects.filter(
            pk=shared_file_id, owner=user
        ).exists():
            has_active_expr = Exists(
                UserShare.objects.filter(
                    owner=user,
                    recipient=OuterRef("pk"),
                    shared_file_id=shared_file_id,
                    revoked_at__isnull=True,
                ).filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))
            )

        return qs.annotate(has_active_share=has_active_expr).order_by("username", "id")

    @classmethod
    @transaction.atomic
    def create_shares(
        cls,
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
        recipient_ids: list[int] | None = None,
        recipient_identifiers: list[str] | None = None,
        permission: str = UserShare.Permission.DOWNLOAD,
        expires_in: timedelta | None = None,
    ) -> list[UserShare]:
        if bool(shared_folder_id) == bool(shared_file_id):
            raise ValidationError("Provide either a folder ID or a file ID, not both.")

        if permission not in UserShare.Permission.values:
            raise ValidationError({"permission": "Invalid permission level."})

        if expires_in is not None and expires_in <= timedelta(0):
            raise ValidationError({"expires_in": "Expiration must be a positive duration."})

        shared_folder: Folder | None = None
        shared_file: FileObject | None = None

        if shared_folder_id:
            shared_folder = (
                Folder.objects.select_for_update()
                .filter(pk=shared_folder_id, owner=user, is_trashed=False)
                .first()
            )
            if shared_folder is None:
                raise NotFound("Folder not found.")
            if shared_folder.is_root:
                raise ValidationError(
                    {"folder_id": "The root 'My Drive' folder cannot be shared."}
                )
            if _has_trashed_ancestor(shared_folder, user.pk):
                raise NotFound("Folder not found.")
        else:
            shared_file = (
                FileObject.objects.select_for_update(of=("self",))
                .select_related("folder")
                .filter(
                    pk=shared_file_id,
                    owner=user,
                    status=FileObject.Status.COMPLETED,
                    is_trashed=False,
                )
                .first()
            )
            if shared_file is None or _has_trashed_ancestor(shared_file.folder, user.pk):
                raise NotFound("File not found.")

        req_ids = list(dict.fromkeys(recipient_ids or []))
        req_idents = list(
            dict.fromkeys(item.strip() for item in (recipient_identifiers or []) if item.strip())
        )

        if not req_ids and not req_idents:
            raise ValidationError(
                {"recipients": "Select at least one recipient to share with."}
            )

        if user.pk in req_ids:
            raise ValidationError(
                {"recipients": "You cannot share an item with yourself."}
            )

        own_username = (user.username or "").lower()
        own_email = (user.email or "").lower()
        for ident in req_idents:
            lowered = ident.lower()
            if lowered == own_username or lowered == own_email:
                raise ValidationError(
                    {"recipients": "You cannot share an item with yourself."}
                )

        resolved_by_id: dict[int, User] = {}
        if req_ids:
            found_by_id = User.objects.filter(
                pk__in=req_ids,
                is_active=True,
                is_verified=True,
            ).only(
                "id",
                "username",
                "email",
                "first_name",
                "last_name",
                "profile_picture_key",
            )
            for u in found_by_id:
                resolved_by_id[u.pk] = u
            if len(resolved_by_id) != len(req_ids):
                raise ValidationError(
                    {
                        "recipients": (
                            "One or more recipients could not be found or are not verified."
                        )
                    }
                )

        resolved_by_ident: dict[str, User] = {}
        if req_idents:
            lower_idents = [ident.lower() for ident in req_idents]
            found_by_ident = list(
                User.objects.annotate(
                    _lower_username=Lower("username"),
                    _lower_email=Lower("email"),
                )
                .filter(is_active=True, is_verified=True)
                .filter(
                    Q(_lower_username__in=lower_idents)
                    | Q(_lower_email__in=lower_idents)
                )
                .only(
                    "id",
                    "username",
                    "email",
                    "first_name",
                    "last_name",
                    "profile_picture_key",
                )
            )
            lookup_map: dict[str, User] = {}
            for u in found_by_ident:
                lookup_map[u.username.lower()] = u
                lookup_map[u.email.lower()] = u

            missing = [ident for ident in req_idents if ident.lower() not in lookup_map]
            if missing:
                raise ValidationError(
                    {
                        "recipients": (
                            "One or more recipients could not be found or are not verified."
                        )
                    }
                )
            for ident in req_idents:
                resolved_by_ident[ident.lower()] = lookup_map[ident.lower()]

        ordered_recipients: list[User] = []
        seen_recipient_ids: set[int] = set()
        for uid in req_ids:
            u = resolved_by_id[uid]
            if u.pk not in seen_recipient_ids:
                seen_recipient_ids.add(u.pk)
                ordered_recipients.append(u)
        for ident in req_idents:
            u = resolved_by_ident[ident.lower()]
            if u.pk not in seen_recipient_ids:
                seen_recipient_ids.add(u.pk)
                ordered_recipients.append(u)

        if len(ordered_recipients) > cls.MAX_RECIPIENTS_PER_REQUEST:
            raise ValidationError(
                {
                    "recipients": (
                        f"You can share with at most {cls.MAX_RECIPIENTS_PER_REQUEST} users per request."
                    )
                }
            )

        target_filter = (
            {"shared_folder": shared_folder}
            if shared_folder is not None
            else {"shared_file": shared_file}
        )
        now = timezone.now()

        existing = list(
            UserShare.objects.select_for_update(of=("self",))
            .select_related("recipient")
            .filter(
                revoked_at__isnull=True,
                recipient_id__in=seen_recipient_ids,
                **target_filter,
            )
        )

        expired_ids: list[UUID] = []
        active_dups: list[UserShare] = []
        for ex in existing:
            if ex.expires_at is not None and ex.expires_at <= now:
                expired_ids.append(ex.pk)
            else:
                active_dups.append(ex)

        if active_dups:
            names = ", ".join(f"@{s.recipient.username}" for s in active_dups)
            raise ValidationError(
                {"recipients": f"Already shared with {names}."}
            )

        if expired_ids:
            UserShare.objects.filter(pk__in=expired_ids).update(
                revoked_at=now,
                updated_at=now,
            )

        expires_at = now + expires_in if expires_in is not None else None
        created_shares: list[UserShare] = []
        try:
            with transaction.atomic():
                for recipient in ordered_recipients:
                    share = UserShare(
                        owner=user,
                        recipient=recipient,
                        shared_folder=shared_folder,
                        shared_file=shared_file,
                        permission=permission,
                        expires_at=expires_at,
                    )
                    share.save()
                    created_shares.append(share)
        except IntegrityError as exc:
            raise ValidationError(
                {
                    "recipients": (
                        "An active share already exists for one or more recipients."
                    )
                }
            ) from exc

        return created_shares

    @staticmethod
    def get_resource_shares_queryset(
        user,
        *,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
        include_inactive: bool = False,
    ):
        if bool(shared_folder_id) == bool(shared_file_id):
            raise ValidationError("Provide either a folder ID or a file ID, not both.")

        if shared_folder_id:
            if not Folder.objects.filter(pk=shared_folder_id, owner=user).exists():
                raise NotFound("Folder not found.")
            target_q = Q(shared_folder_id=shared_folder_id)
        else:
            if not FileObject.objects.filter(pk=shared_file_id, owner=user).exists():
                raise NotFound("File not found.")
            target_q = Q(shared_file_id=shared_file_id)

        qs = (
            UserShare.objects.select_related(
                "owner", "recipient", "shared_folder", "shared_file"
            )
            .filter(owner=user)
            .filter(target_q)
        )
        if not include_inactive:
            now = timezone.now()
            qs = qs.filter(revoked_at__isnull=True).filter(
                Q(expires_at__isnull=True) | Q(expires_at__gt=now)
            )
        return qs.order_by("-created_at", "-id")

    @classmethod
    def get_shared_by_me_queryset(
        cls,
        user,
        *,
        include_inactive: bool = True,
        status_filter: str | None = None,
        item_type: str | None = None,
        permission: str | None = None,
        search_query: str | None = None,
    ):
        qs = UserShare.objects.select_related(
            "owner", "recipient", "shared_folder", "shared_file"
        ).filter(owner=user)

        filters = cls._owner_share_status_filters(timezone.now())
        normalized_status = (status_filter or "").strip().lower()
        if normalized_status and normalized_status != "all":
            if normalized_status not in filters:
                raise ValidationError(
                    {
                        "status": (
                            "Must be one of: all, active, expired, revoked, trashed."
                        )
                    }
                )
            if not include_inactive and normalized_status != "active":
                return qs.none()
            qs = qs.filter(filters[normalized_status])
        elif not include_inactive:
            qs = qs.filter(filters["active"])

        normalized_type = (item_type or "").strip().lower()
        if normalized_type:
            if normalized_type == "folder":
                qs = qs.filter(shared_folder__isnull=False)
            elif normalized_type == "file":
                qs = qs.filter(shared_file__isnull=False)
            else:
                raise ValidationError(
                    {"item_type": "Must be either 'folder' or 'file'."}
                )

        normalized_perm = (permission or "").strip().lower()
        if normalized_perm:
            if normalized_perm not in UserShare.Permission.values:
                raise ValidationError(
                    {"permission": "Must be either 'view' or 'download'."}
                )
            qs = qs.filter(permission=normalized_perm)

        q = (search_query or "").strip()
        if q:
            qs = qs.filter(
                Q(shared_folder__name__icontains=q)
                | Q(shared_file__original_name__icontains=q)
                | Q(recipient__username__icontains=q)
                | Q(recipient__email__icontains=q)
                | Q(recipient__first_name__icontains=q)
                | Q(recipient__last_name__icontains=q)
            )

        return qs.order_by("-created_at", "-id")

    @classmethod
    def get_shared_by_me_summary(cls, user) -> dict[str, int]:
        filters = cls._owner_share_status_filters(timezone.now())
        agg = UserShare.objects.filter(owner=user).aggregate(
            all=Count("id"),
            active=Count("id", filter=filters["active"]),
            expired=Count("id", filter=filters["expired"]),
            revoked=Count("id", filter=filters["revoked"]),
            trashed=Count("id", filter=filters["trashed"]),
        )
        return {k: int(v or 0) for k, v in agg.items()}

    @staticmethod
    def get_shared_with_me_queryset(
        user,
        *,
        item_type: str | None = None,
        permission: str | None = None,
        search_query: str | None = None,
    ):
        now = timezone.now()
        qs = (
            UserShare.objects.select_related(
                "owner", "recipient", "shared_folder", "shared_file"
            )
            .filter(recipient=user, revoked_at__isnull=True)
            .filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))
            .filter(
                Q(shared_folder__isnull=False, shared_folder__is_trashed=False)
                | Q(
                    shared_file__isnull=False,
                    shared_file__is_trashed=False,
                    shared_file__status=FileObject.Status.COMPLETED,
                )
            )
        )

        normalized_type = (item_type or "").strip().lower()
        if normalized_type:
            if normalized_type == "folder":
                qs = qs.filter(shared_folder__isnull=False)
            elif normalized_type == "file":
                qs = qs.filter(shared_file__isnull=False)
            else:
                raise ValidationError(
                    {"item_type": "Must be either 'folder' or 'file'."}
                )

        normalized_perm = (permission or "").strip().lower()
        if normalized_perm:
            if normalized_perm not in UserShare.Permission.values:
                raise ValidationError(
                    {"permission": "Must be either 'view' or 'download'."}
                )
            qs = qs.filter(permission=normalized_perm)

        q = (search_query or "").strip()
        if q:
            qs = qs.filter(
                Q(shared_folder__name__icontains=q)
                | Q(shared_file__original_name__icontains=q)
                | Q(owner__username__icontains=q)
                | Q(owner__email__icontains=q)
                | Q(owner__first_name__icontains=q)
                | Q(owner__last_name__icontains=q)
            )

        return qs.order_by("-created_at", "-id")

    @staticmethod
    @transaction.atomic
    def update_share(
        user,
        *,
        share_id: UUID,
        permission: str | None = None,
        update_expires: bool = False,
        expires_in: timedelta | None = None,
    ) -> UserShare:
        share = (
            UserShare.objects.select_for_update(of=("self",))
            .select_related("owner", "recipient", "shared_folder", "shared_file")
            .filter(owner=user, pk=share_id)
            .first()
        )
        if share is None:
            raise NotFound("Share not found.")
        if share.revoked_at is not None:
            raise ValidationError({"detail": "Revoked shares cannot be modified."})
        target = share.target
        if target is None or target.is_trashed:
            raise ValidationError(
                {"detail": "Cannot modify a share for a trashed item."}
            )

        update_fields: list[str] = ["updated_at"]
        if permission is not None:
            if permission not in UserShare.Permission.values:
                raise ValidationError({"permission": "Invalid permission level."})
            share.permission = permission
            update_fields.append("permission")

        if update_expires:
            if expires_in is not None and expires_in <= timedelta(0):
                raise ValidationError(
                    {"expires_in": "Expiration must be a positive duration."}
                )
            share.expires_at = (
                timezone.now() + expires_in if expires_in is not None else None
            )
            update_fields.append("expires_at")

        if len(update_fields) > 1:
            share.save(update_fields=update_fields)
        return share

    @staticmethod
    @transaction.atomic
    def revoke_share(user, *, share_id: UUID) -> UserShare:
        share = (
            UserShare.objects.select_for_update(of=("self",))
            .select_related("owner", "recipient", "shared_folder", "shared_file")
            .filter(owner=user, pk=share_id)
            .first()
        )
        if share is None:
            raise NotFound("Share not found.")
        if share.revoked_at is None:
            share.revoked_at = timezone.now()
            share.save(update_fields=["revoked_at", "updated_at"])
        return share

    @staticmethod
    @transaction.atomic
    def delete_share(user, *, share_id: UUID) -> None:
        share = (
            UserShare.objects.select_for_update()
            .filter(owner=user, pk=share_id)
            .first()
        )
        if share is None:
            raise NotFound("Share not found.")
        share.delete()

    @staticmethod
    @transaction.atomic
    def bulk_revoke_shares(
        user,
        *,
        share_ids: list[UUID] | None = None,
        shared_folder_id: UUID | None = None,
        shared_file_id: UUID | None = None,
    ) -> int:
        now = timezone.now()
        if share_ids:
            unique_ids = list(dict.fromkeys(share_ids))
            owned_count = UserShare.objects.filter(
                owner=user, pk__in=unique_ids
            ).count()
            if owned_count != len(unique_ids):
                raise NotFound("One or more shares were not found.")
            return UserShare.objects.filter(
                owner=user,
                pk__in=unique_ids,
                revoked_at__isnull=True,
            ).update(revoked_at=now, updated_at=now)

        if shared_folder_id:
            if not Folder.objects.filter(pk=shared_folder_id, owner=user).exists():
                raise NotFound("Folder not found.")
            return UserShare.objects.filter(
                owner=user,
                shared_folder_id=shared_folder_id,
                revoked_at__isnull=True,
            ).update(revoked_at=now, updated_at=now)

        if shared_file_id:
            if not FileObject.objects.filter(pk=shared_file_id, owner=user).exists():
                raise NotFound("File not found.")
            return UserShare.objects.filter(
                owner=user,
                shared_file_id=shared_file_id,
                revoked_at__isnull=True,
            ).update(revoked_at=now, updated_at=now)

        raise ValidationError(
            "Provide exactly one of 'share_ids', 'folder_id', or 'file_id'."
        )

    @staticmethod
    def get_accessible_share(user, *, share_id: UUID) -> UserShare:
        share = (
            UserShare.objects.select_related(
                "owner",
                "recipient",
                "shared_folder",
                "shared_file",
                "shared_file__folder",
            )
            .filter(pk=share_id)
            .filter(Q(recipient=user) | Q(owner=user))
            .first()
        )
        if share is None or not share.is_active:
            raise NotFound("Shared item not found or access has been revoked.")

        if share.shared_folder_id:
            if _has_trashed_ancestor(share.shared_folder, share.owner_id):
                raise NotFound("Shared item not found or access has been revoked.")
        elif share.shared_file_id:
            if _has_trashed_ancestor(share.shared_file.folder, share.owner_id):
                raise NotFound("Shared item not found or access has been revoked.")
        return share

    @staticmethod
    def resolve_shared_folder(
        share: UserShare,
        folder_id: str | UUID | None = None,
    ) -> tuple[Folder, list[dict]]:
        if not share.shared_folder_id:
            raise NotFound("This share does not reference a folder.")

        root_folder = share.shared_folder
        if not folder_id:
            return root_folder, [
                {
                    "id": str(root_folder.pk),
                    "name": root_folder.name,
                    "is_root": True,
                }
            ]

        try:
            target_uuid = UUID(str(folder_id))
        except (ValueError, TypeError) as exc:
            raise NotFound("Folder not found.") from exc

        if target_uuid == root_folder.pk:
            return root_folder, [
                {
                    "id": str(root_folder.pk),
                    "name": root_folder.name,
                    "is_root": True,
                }
            ]

        target = (
            Folder.objects.select_related("parent__parent__parent__parent")
            .filter(
                pk=target_uuid,
                owner_id=share.owner_id,
                is_trashed=False,
            )
            .first()
        )
        if target is None:
            raise NotFound("Folder not found.")

        crumbs: list[dict] = []
        node: Folder | None = target
        seen: set[UUID] = set()
        found_root = False
        steps = 0

        while node is not None and steps <= MAX_FOLDER_DEPTH + 1:
            if node.pk in seen or node.is_trashed or node.owner_id != share.owner_id:
                raise NotFound("Folder not found.")
            seen.add(node.pk)
            is_root = node.pk == root_folder.pk
            crumbs.append(
                {
                    "id": str(node.pk),
                    "name": node.name,
                    "is_root": is_root,
                }
            )
            if is_root:
                found_root = True
                break
            node = node.parent
            steps += 1

        if not found_root:
            raise NotFound("Folder not found.")

        crumbs.reverse()
        return target, crumbs

    @classmethod
    def resolve_shared_file(
        cls,
        share: UserShare,
        file_id: str | UUID | None = None,
    ) -> FileObject:
        if share.shared_file_id:
            if file_id is not None and str(file_id) != "":
                try:
                    requested_uuid = UUID(str(file_id))
                except (ValueError, TypeError) as exc:
                    raise NotFound("File not found.") from exc
                if requested_uuid != share.shared_file_id:
                    raise NotFound("File not found.")
            file_obj = share.shared_file
            if file_obj.is_trashed or file_obj.status != FileObject.Status.COMPLETED:
                raise NotFound("File not found.")
            return file_obj

        if not share.shared_folder_id or not file_id:
            raise NotFound("File not found.")

        try:
            file_uuid = UUID(str(file_id))
        except (ValueError, TypeError) as exc:
            raise NotFound("File not found.") from exc

        file_obj = (
            FileObject.objects.select_related("folder")
            .filter(
                pk=file_uuid,
                owner_id=share.owner_id,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
            )
            .first()
        )
        if file_obj is None:
            raise NotFound("File not found.")

        cls.resolve_shared_folder(share, file_obj.folder_id)
        return file_obj

    @classmethod
    def build_shared_preview_url(
        cls,
        share: UserShare,
        *,
        file_id: str | UUID | None = None,
        inline: bool = True,
    ) -> dict:
        file_obj = cls.resolve_shared_file(share, file_id)
        if not share.allow_download and not is_file_previewable(file_obj):
            raise PermissionDenied(
                "This file cannot be previewed and downloads are disabled for this share."
            )

        allow_inline = bool(inline and file_obj.mime_type in SAFE_INLINE_MIME_TYPES)
        safe_content_type = (
            file_obj.mime_type if allow_inline else "application/octet-stream"
        )
        expires_in = int(getattr(settings, "DRIVE_PRESIGNED_PREVIEW_EXPIRY", 180))
        url = generate_download_url(
            file_obj.object_key,
            expires_in=expires_in,
            download_filename=file_obj.original_name,
            inline=allow_inline,
            response_content_type=file_obj.mime_type if allow_inline else None,
        )
        return {
            "url": url,
            "filename": file_obj.original_name,
            "mime_type": safe_content_type,
            "inline": allow_inline,
            "expires_in": expires_in,
        }

    @classmethod
    def build_shared_file_download_url(
        cls,
        share: UserShare,
        *,
        file_id: str | UUID | None = None,
    ) -> dict:
        if not share.allow_download:
            raise PermissionDenied("Downloads are disabled for this share.")

        file_obj = cls.resolve_shared_file(share, file_id)
        expires_in = int(getattr(settings, "DRIVE_PRESIGNED_SHARE_DOWNLOAD_EXPIRY", 300))
        url = generate_download_url(
            file_obj.object_key,
            expires_in=expires_in,
            download_filename=file_obj.original_name,
            inline=False,
            response_content_type=None,
        )
        return {
            "url": url,
            "filename": file_obj.original_name,
            "mime_type": "application/octet-stream",
            "inline": False,
            "expires_in": expires_in,
        }

    @classmethod
    def build_shared_folder_zip_stream(
        cls,
        share: UserShare,
        *,
        folder_id: str | UUID | None = None,
    ) -> tuple[Iterator[bytes], str]:
        if not share.allow_download:
            raise PermissionDenied("Downloads are disabled for this share.")

        target_folder, _ = cls.resolve_shared_folder(share, folder_id)
        return _prepare_folder_zip_stream(target_folder)

    @classmethod
    def build_shared_folder_zip(
        cls,
        share: UserShare,
        *,
        folder_id: str | UUID | None = None,
    ) -> tuple[BinaryIO, str, int]:
        if not share.allow_download:
            raise PermissionDenied("Downloads are disabled for this share.")

        target_folder, _ = cls.resolve_shared_folder(share, folder_id)
        return _build_folder_zip_temp_file(target_folder)

    @classmethod
    def create_zip_export_job(
        cls,
        user,
        share: UserShare,
        *,
        folder_id: str | UUID | None = None,
    ) -> ZipExportJob:
        if not share.allow_download:
            raise PermissionDenied("Downloads are disabled for this share.")
        target_folder, _ = cls.resolve_shared_folder(share, folder_id)
        _validate_folder_zip_size(
            target_folder,
            max_bytes=int(getattr(settings, "DRIVE_MAX_ZIP_DOWNLOAD_BYTES", 500 * 1024 * 1024)),
        )
        job = ZipExportJob.objects.create(
            folder=target_folder,
            requested_by=user,
            user_share=share,
            status=ZipExportJob.Status.PENDING,
        )
        from drive.tasks import generate_zip_export_task

        generate_zip_export_task.delay(str(job.pk))
        return job
