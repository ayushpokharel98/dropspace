from uuid import UUID

from django.conf import settings
from django.db.models import Q
from django.http import StreamingHttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from api.storage import StorageError, generate_download_url, sanitize_disposition_filename
from drive.models import FileObject, Folder, ShareLink, ZipExportJob
from drive.pagination import (
    FILE_CREATED_SPEC,
    FILE_UPDATED_SPEC,
    FOLDER_NAME_SPEC,
    FOLDER_TREE_SPEC,
    SHARE_LINK_SPEC,
    TRASHED_SPEC,
    USER_SEARCH_SPEC,
    USER_SHARE_SPEC,
    CursorPage,
    compute_filter_context_hash,
    paginate_queryset_cursor,
    parse_dual_target,
    parse_page_size,
)
from drive.permissions import IsVerifiedUser
from drive.serializers import (
    BulkRevokeUserSharesSerializer,
    CompleteUploadSerializer,
    CreateFolderSerializer,
    CreateUserShareSerializer,
    FileObjectSerializer,
    FolderSerializer,
    InitiateUploadSerializer,
    OwnerUserShareSerializer,
    PartUrlsRequestSerializer,
    RecipientUserShareSerializer,
    ShareUserSearchResultSerializer,
    UpdateFileSerializer,
    UpdateFolderSerializer,
    UpdateUserShareSerializer,
    OwnerShareLinkSerializer,
    PublicShareLinkSerializer,
    PublicSharedFileSerializer,
    PublicSharedFolderSerializer,
    CreatePublicLinkSerializer,
    UpdateOwnerShareLinkSerializer,
    VerifyPublicLinkPasswordSerializer,
)
from drive.services import (
    DriveFileService,
    DriveFolderService,
    DrivePublicShareService,
    DriveUploadService,
    DriveUserShareService,
    ZipBusyError,
    collect_descendant_folder_ids,
    get_breadcrumbs,
    get_or_create_root_folder,
    get_storage_usage,
    resolve_folder_for_user,
)
from drive.throttles import (
    BulkShareThrottle,
    DriveSearchThrottle,
    OwnerPublicLinkThrottle,
    PublicShareDownloadThrottle,
    PublicShareReadThrottle,
    PublicShareVerifyIPThrottle,
    PublicShareVerifyTokenThrottle,
    PublicShareZipThrottle,
    ShareCreateThrottle,
    ShareRevokeThrottle,
    ShareUpdateThrottle,
    UserSearchThrottle,
)

from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils.timezone import timedelta
from rest_framework import serializers

class BaseDriveView(APIView):
    permission_classes = [IsAuthenticated, IsVerifiedUser]


def _paginate_dual_collections(
    request,
    folders_qs,
    files_qs,
    *,
    folders_spec,
    files_spec,
    default_page_size: int = 50,
    max_page_size: int = 100,
    context_key: str | None = None,
) -> tuple[CursorPage, CursorPage]:
    target = parse_dual_target(request)
    page_size = parse_page_size(
        request,
        default=default_page_size,
        max_size=max_page_size,
    )
    empty_page = CursorPage(
        items=[],
        next_cursor=None,
        has_more=False,
        page_size=page_size,
    )

    if target == "files":
        folders_page = empty_page
    else:
        folders_page = paginate_queryset_cursor(
            folders_qs,
            spec=folders_spec,
            cursor=request.query_params.get("folders_cursor"),
            page_size=page_size,
            cursor_param="folders_cursor",
            context_key=context_key,
        )

    if target == "folders":
        files_page = empty_page
    else:
        files_page = paginate_queryset_cursor(
            files_qs,
            spec=files_spec,
            cursor=request.query_params.get("files_cursor"),
            page_size=page_size,
            cursor_param="files_cursor",
            context_key=context_key,
        )

    return folders_page, files_page


class StorageQuotaView(BaseDriveView):
    def get(self, request):
        get_or_create_root_folder(request.user)
        return Response(get_storage_usage(request.user))


class FolderContentsView(BaseDriveView):
    def get(self, request, folder_id: str = "root"):
        folder = resolve_folder_for_user(request.user, folder_id, include_trashed=False)

        subfolders = Folder.objects.filter(
            owner=request.user,
            parent=folder,
            is_trashed=False,
        )

        files = FileObject.objects.select_related("folder").filter(
            owner=request.user,
            folder=folder,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        )

        folders_page, files_page = _paginate_dual_collections(
            request,
            subfolders,
            files,
            folders_spec=FOLDER_NAME_SPEC,
            files_spec=FILE_CREATED_SPEC,
        )

        return Response(
            {
                "folder": FolderSerializer(folder).data,
                "breadcrumbs": get_breadcrumbs(folder),
                "folders": FolderSerializer(folders_page.items, many=True).data,
                "files": FileObjectSerializer(files_page.items, many=True).data,
                "storage": get_storage_usage(request.user),
                "pagination": {
                    "folders": folders_page.to_meta(),
                    "files": files_page.to_meta(),
                },
            }
        )


class FolderCreateView(BaseDriveView):
    def post(self, request):
        serializer = CreateFolderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        folder = DriveFolderService.create_folder(
            request.user,
            name=serializer.validated_data["name"],
            parent_id=serializer.validated_data.get("parent_id") or "root",
        )
        return Response(FolderSerializer(folder).data, status=status.HTTP_201_CREATED)


class FolderTreeView(BaseDriveView):
    """
    Returns non-trashed folders for the 'Move to...' modal, excluding any
    folder being moved and its descendants to prevent cycles.
    """

    def get(self, request):
        get_or_create_root_folder(request.user)
        exclude_raw = request.query_params.get("exclude_folder_id")
        excluded_ids: set[UUID] = set()

        if exclude_raw:
            try:
                exclude_uuid = UUID(str(exclude_raw))
                if Folder.objects.filter(owner=request.user, pk=exclude_uuid).exists():
                    excluded_ids.update(
                        collect_descendant_folder_ids(exclude_uuid, request.user.pk)
                    )
            except ValueError:
                pass

        qs = Folder.objects.filter(owner=request.user, is_trashed=False)
        if excluded_ids:
            qs = qs.exclude(id__in=excluded_ids)

        page_size = parse_page_size(request, default=50, max_size=200)
        page = paginate_queryset_cursor(
            qs,
            spec=FOLDER_TREE_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
        )

        return Response(
            {
                "folders": FolderSerializer(page.items, many=True).data,
                "pagination": page.to_meta(),
            }
        )


class FolderDetailView(BaseDriveView):
    def get(self, request, folder_id: UUID):
        return FolderContentsView().get(request, folder_id=str(folder_id))

    def patch(self, request, folder_id: UUID):
        serializer = UpdateFolderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        folder = DriveFolderService.update_folder(
            request.user,
            folder_id=folder_id,
            name=serializer.validated_data.get("name"),
            parent_id=serializer.validated_data.get("parent_id"),
            is_starred=serializer.validated_data.get("is_starred"),
        )
        return Response(FolderSerializer(folder).data)

    def delete(self, request, folder_id: UUID):
        deleted_files = DriveFolderService.permanently_delete_folder(
            request.user,
            folder_id=folder_id,
        )
        return Response(
            {
                "detail": "Folder permanently deleted.",
                "deleted_files": deleted_files,
                "storage": get_storage_usage(request.user),
            },
            status=status.HTTP_200_OK,
        )


class FolderTrashView(BaseDriveView):
    def post(self, request, folder_id: UUID):
        folder = DriveFolderService.trash_folder(request.user, folder_id=folder_id)
        return Response(FolderSerializer(folder).data)


class FolderRestoreView(BaseDriveView):
    def post(self, request, folder_id: UUID):
        folder = DriveFolderService.restore_folder(request.user, folder_id=folder_id)
        return Response(FolderSerializer(folder).data)


class FileDetailView(BaseDriveView):
    def patch(self, request, file_id: UUID):
        serializer = UpdateFileSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        file_obj = DriveFileService.update_file(
            request.user,
            file_id=file_id,
            name=serializer.validated_data.get("name"),
            folder_id=serializer.validated_data.get("folder_id"),
            is_starred=serializer.validated_data.get("is_starred"),
        )
        return Response(FileObjectSerializer(file_obj).data)

    def delete(self, request, file_id: UUID):
        DriveFileService.permanently_delete_file(request.user, file_id=file_id)
        return Response(
            {
                "detail": "File permanently deleted.",
                "storage": get_storage_usage(request.user),
            },
            status=status.HTTP_200_OK,
        )


class FileTrashView(BaseDriveView):
    def post(self, request, file_id: UUID):
        file_obj = DriveFileService.trash_file(request.user, file_id=file_id)
        return Response(FileObjectSerializer(file_obj).data)


class FileRestoreView(BaseDriveView):
    def post(self, request, file_id: UUID):
        file_obj = DriveFileService.restore_file(request.user, file_id=file_id)
        return Response(FileObjectSerializer(file_obj).data)


class FileDownloadView(BaseDriveView):
    def get(self, request, file_id: UUID):
        inline = request.query_params.get("inline") in {"1", "true", "True"}
        try:
            payload = DriveFileService.build_download_url(
                request.user,
                file_id=file_id,
                inline=inline,
            )
        except StorageError:
            return Response(
                {"detail": "Could not generate download link right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload)


class StarredListView(BaseDriveView):
    def get(self, request):
        folders = Folder.objects.filter(
            owner=request.user,
            is_root=False,
            is_trashed=False,
            is_starred=True,
        )
        files = FileObject.objects.select_related("folder").filter(
            owner=request.user,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
            is_starred=True,
        )
        folders_page, files_page = _paginate_dual_collections(
            request,
            folders,
            files,
            folders_spec=FOLDER_NAME_SPEC,
            files_spec=FILE_UPDATED_SPEC,
        )
        return Response(
            {
                "folders": FolderSerializer(folders_page.items, many=True).data,
                "files": FileObjectSerializer(files_page.items, many=True).data,
                "pagination": {
                    "folders": folders_page.to_meta(),
                    "files": files_page.to_meta(),
                },
            }
        )


class RecentsListView(BaseDriveView):
    def get(self, request):
        files = FileObject.objects.select_related("folder").filter(
            owner=request.user,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        )
        page_size = parse_page_size(request, default=50, max_size=100)
        page = paginate_queryset_cursor(
            files,
            spec=FILE_UPDATED_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
        )
        return Response(
            {
                "files": FileObjectSerializer(page.items, many=True).data,
                "pagination": page.to_meta(),
            }
        )


class SearchDriveView(BaseDriveView):
    throttle_classes = [DriveSearchThrottle]

    def get(self, request):
        query = (request.query_params.get("q") or "").strip()
        if len(query) > 200:
            raise ValidationError({"q": "Search query cannot exceed 200 characters."})
        if not query:
            empty_meta = {"next_cursor": None, "has_more": False, "page_size": 30}
            return Response(
                {
                    "folders": [],
                    "files": [],
                    "pagination": {"folders": empty_meta, "files": empty_meta},
                }
            )

        folders = Folder.objects.filter(
            owner=request.user,
            is_root=False,
            is_trashed=False,
            name__icontains=query,
        )

        files = FileObject.objects.select_related("folder").filter(
            owner=request.user,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
            original_name__icontains=query,
        )
        context_key = compute_filter_context_hash({"q": query})
        folders_page, files_page = _paginate_dual_collections(
            request,
            folders,
            files,
            folders_spec=FOLDER_NAME_SPEC,
            files_spec=FILE_UPDATED_SPEC,
            default_page_size=30,
            max_page_size=100,
            context_key=context_key,
        )
        return Response(
            {
                "folders": FolderSerializer(folders_page.items, many=True).data,
                "files": FileObjectSerializer(files_page.items, many=True).data,
                "pagination": {
                    "folders": folders_page.to_meta(),
                    "files": files_page.to_meta(),
                },
            }
        )


class TrashListView(BaseDriveView):
    def get(self, request):
        # Show top-level trashed folders (whose parent is not trashed)
        folders = (
            Folder.objects.select_related("parent")
            .filter(
                owner=request.user,
                is_root=False,
                is_trashed=True,
            )
            .filter(Q(parent__isnull=True) | Q(parent__is_trashed=False))
        )

        # Show trashed files whose parent folder is NOT trashed
        files = FileObject.objects.select_related("folder").filter(
            owner=request.user,
            status=FileObject.Status.COMPLETED,
            is_trashed=True,
            folder__is_trashed=False,
        )

        folders_page, files_page = _paginate_dual_collections(
            request,
            folders,
            files,
            folders_spec=TRASHED_SPEC,
            files_spec=TRASHED_SPEC,
        )

        return Response(
            {
                "folders": FolderSerializer(folders_page.items, many=True).data,
                "files": FileObjectSerializer(files_page.items, many=True).data,
                "retention_days": int(
                    getattr(settings, "DRIVE_TRASH_RETENTION_DAYS", 30)
                ),
                "storage": get_storage_usage(request.user),
                "pagination": {
                    "folders": folders_page.to_meta(),
                    "files": files_page.to_meta(),
                },
            }
        )

    def delete(self, request):
        purged_files = DriveFileService.empty_trash(request.user)
        return Response(
            {
                "detail": "Trash emptied.",
                "purged_files": purged_files,
                "storage": get_storage_usage(request.user),
            }
        )


# ------------------------------------------------------------------
# Upload Endpoints (Single PUT + Multipart + Resume + Abort)
# ------------------------------------------------------------------


class UploadInitiateView(BaseDriveView):
    def post(self, request):
        serializer = InitiateUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            payload = DriveUploadService.initiate_upload(
                request.user,
                folder_id=serializer.validated_data.get("folder_id") or "root",
                filename=serializer.validated_data["filename"],
                size=serializer.validated_data["size"],
                mime_type=serializer.validated_data.get("mime_type"),
            )
        except StorageError:
            return Response(
                {"detail": "Storage service is unreachable. Please try again."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload, status=status.HTTP_201_CREATED)


class UploadPartUrlsView(BaseDriveView):
    def post(self, request, file_id: UUID):
        serializer = PartUrlsRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        part_numbers = serializer.validated_data["resolved_part_numbers"]
        try:
            payload = DriveUploadService.generate_part_urls(
                request.user,
                file_id=file_id,
                part_numbers=part_numbers,
            )
        except StorageError:
            return Response(
                {"detail": "Failed to sign upload part URL."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        if len(part_numbers) == 1:
            payload["upload_url"] = payload["urls"][str(part_numbers[0])]
        return Response(payload)


class UploadPartsStatusView(BaseDriveView):
    def get(self, request, file_id: UUID):
        try:
            payload = DriveUploadService.get_upload_status_and_parts(
                request.user,
                file_id=file_id,
            )
        except StorageError:
            return Response(
                {"detail": "Could not query uploaded parts from storage."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload)


class UploadCompleteView(BaseDriveView):
    def post(self, request, file_id: UUID):
        serializer = CompleteUploadSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)

        try:
            file_obj = DriveUploadService.complete_upload(
                request.user,
                file_id=file_id,
                parts=serializer.validated_data.get("parts"),
            )
        except ValidationError:
            raise
        except StorageError:
            return Response(
                {"detail": "Failed to finalize upload in storage."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        return Response(
            {
                "file": FileObjectSerializer(file_obj).data,
                "storage": get_storage_usage(request.user),
            }
        )


class UploadAbortView(BaseDriveView):
    def post(self, request, file_id: UUID):
        DriveUploadService.abort_upload(request.user, file_id=file_id)
        return Response(
            {
                "detail": "Upload aborted.",
                "storage": get_storage_usage(request.user),
            }
        )


class CreatePublicLinkView(BaseDriveView):
    def get_throttles(self):
        if self.request.method == "POST":
            return [OwnerPublicLinkThrottle()]
        return super().get_throttles()

    def get(self, request):
        raw_folder_id = request.query_params.get("folder_id")
        raw_file_id = request.query_params.get("file_id")

        folder_uuid = None
        file_uuid = None

        if raw_folder_id:
            try:
                folder_uuid = UUID(str(raw_folder_id))
            except (ValueError, TypeError) as exc:
                raise ValidationError({"folder_id": "Invalid folder UUID."}) from exc

        if raw_file_id:
            try:
                file_uuid = UUID(str(raw_file_id))
            except (ValueError, TypeError) as exc:
                raise ValidationError({"file_id": "Invalid file UUID."}) from exc

        if folder_uuid and file_uuid:
            raise ValidationError("Provide either a folder ID or a file ID, not both.")

        include_inactive = request.query_params.get("include_inactive") in {
            "1",
            "true",
            "True",
        }
        status_filter = request.query_params.get("status")
        search_query = request.query_params.get("q")
        links_qs = DrivePublicShareService.get_owner_links_queryset(
            request.user,
            shared_folder_id=folder_uuid,
            shared_file_id=file_uuid,
            include_inactive=include_inactive,
            status_filter=status_filter,
            search_query=search_query,
        )
        page_size = parse_page_size(request, default=20, max_size=100)
        links_ctx = compute_filter_context_hash(
            {
                "folder_id": folder_uuid,
                "file_id": file_uuid,
                "include_inactive": include_inactive,
                "status": status_filter,
                "q": search_query,
            }
        )
        page = paginate_queryset_cursor(
            links_qs,
            spec=SHARE_LINK_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
            context_key=links_ctx,
        )
        payload = {
            "links": OwnerShareLinkSerializer(
                page.items,
                many=True,
                context={"request": request},
            ).data,
            "pagination": page.to_meta(),
        }
        if include_inactive:
            payload["summary"] = DrivePublicShareService.get_owner_links_summary(
                request.user
            )
        return Response(payload)

    def post(self, request):
        serializer = CreatePublicLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        data = serializer.validated_data

        try:
            shared_link = DrivePublicShareService.create_link(
                request.user,
                shared_folder_id=data.get("folder_id"),
                shared_file_id=data.get("file_id"),
                password=data.get("password"),
                expires_in=(
                    timedelta(seconds=data["expires_in"])
                    if data.get("expires_in") is not None
                    else None
                ),
                allow_download=data.get("allow_download", True),
            )
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages)

        link_data = OwnerShareLinkSerializer(
            shared_link,
            context={"request": request},
        ).data

        return Response(
            {
                "detail": "Link created successfully.",
                "token": link_data["token"],
                "link": link_data,
            },
            status=status.HTTP_201_CREATED,
        )


class OwnerShareLinkDetailView(BaseDriveView):
    throttle_classes = [OwnerPublicLinkThrottle]

    def patch(self, request, link_id: UUID):
        serializer = UpdateOwnerShareLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            link = DrivePublicShareService.update_owner_link(
                request.user,
                link_id=link_id,
                allow_download=data.get("allow_download"),
                update_password="password" in data,
                password=data.get("password"),
                update_expires="expires_in" in data,
                expires_in=(
                    timedelta(seconds=data["expires_in"])
                    if data.get("expires_in") is not None
                    else None
                ),
            )
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages)

        return Response(
            {
                "detail": "Share link updated.",
                "link": OwnerShareLinkSerializer(
                    link,
                    context={"request": request},
                ).data,
            }
        )

    def delete(self, request, link_id: UUID):
        DrivePublicShareService.delete_owner_link(request.user, link_id=link_id)
        return Response({"detail": "Share link deleted."})


class OwnerShareLinkRevokeView(BaseDriveView):
    throttle_classes = [OwnerPublicLinkThrottle]

    def post(self, request, link_id: UUID):
        link = DrivePublicShareService.revoke_owner_link(request.user, link_id=link_id)
        return Response(
            {
                "detail": "Share link revoked.",
                "link": OwnerShareLinkSerializer(
                    link,
                    context={"request": request},
                ).data,
            }
        )


def _extract_unlock_token(request) -> str | None:
    """Read unlock token strictly from request header (never query string/URL logs)."""
    return request.headers.get("X-Share-Unlock-Token") or None


def _serialize_zip_export_job(job: ZipExportJob) -> dict:
    payload: dict = {
        "job_id": str(job.pk),
        "status": job.status,
        "filename": job.zip_filename or None,
        "size": int(job.zip_size or 0),
        "expires_at": job.expires_at.isoformat() if job.expires_at else None,
        "error": job.error_message or None,
        "download_url": None,
    }
    if job.status == ZipExportJob.Status.READY and job.object_key:
        if job.expires_at and job.expires_at <= timezone.now():
            payload["status"] = "expired"
            payload["error"] = "ZIP export has expired. Please start a new download."
        else:
            expires_in = int(
                getattr(settings, "DRIVE_PRESIGNED_SHARE_DOWNLOAD_EXPIRY", 300)
            )
            payload["download_url"] = generate_download_url(
                job.object_key,
                expires_in=expires_in,
                download_filename=job.zip_filename or "folder.zip",
                inline=False,
            )
            payload["expires_in"] = expires_in
    return payload


def _build_public_share_payload(
    request,
    shared_link: ShareLink,
    *,
    folder_id: str | None = None,
    unlocked: bool,
) -> dict:
    item_type = "folder" if shared_link.shared_folder_id else "file"
    base = {
        "link": PublicShareLinkSerializer(
            shared_link,
            context={"request": request},
        ).data,
        "item_type": item_type,
        "requires_password": not unlocked,
        "unlocked": unlocked,
    }
    if not unlocked:
        return base

    if shared_link.shared_file_id:
        base["file"] = PublicSharedFileSerializer(shared_link.shared_file).data
        return base

    current_folder = DrivePublicShareService.resolve_shared_folder(
        shared_link,
        folder_id=folder_id,
    )
    subfolders = Folder.objects.filter(
        owner_id=shared_link.created_by_id,
        parent=current_folder,
        is_trashed=False,
    )
    files = FileObject.objects.filter(
        owner_id=shared_link.created_by_id,
        folder=current_folder,
        status=FileObject.Status.COMPLETED,
        is_trashed=False,
    )

    folders_page, files_page = _paginate_dual_collections(
        request,
        subfolders,
        files,
        folders_spec=FOLDER_NAME_SPEC,
        files_spec=FILE_CREATED_SPEC,
        context_key=compute_filter_context_hash({"folder_id": current_folder.pk}),
    )

    base["root_folder"] = PublicSharedFolderSerializer(shared_link.shared_folder).data
    base["folder"] = PublicSharedFolderSerializer(current_folder).data
    base["breadcrumbs"] = DrivePublicShareService.get_shared_breadcrumbs(
        shared_link.shared_folder,
        current_folder,
    )
    base["folders"] = PublicSharedFolderSerializer(
        folders_page.items, many=True
    ).data
    base["files"] = PublicSharedFileSerializer(files_page.items, many=True).data
    base["pagination"] = {
        "folders": folders_page.to_meta(),
        "files": files_page.to_meta(),
    }
    return base


class PublicShareLinkDetailView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PublicShareReadThrottle]

    def get(self, request, raw_token: str):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        unlocked = DrivePublicShareService.is_unlocked(
            shared_link,
            _extract_unlock_token(request),
        )
        folder_id = request.query_params.get("folder_id")
        return Response(
            _build_public_share_payload(
                request,
                shared_link,
                folder_id=folder_id,
                unlocked=unlocked,
            )
        )


class PublicShareLinkVerifyView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PublicShareVerifyIPThrottle, PublicShareVerifyTokenThrottle]

    def post(self, request, raw_token: str):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        serializer = VerifyPublicLinkPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        unlock_token = DrivePublicShareService.verify_password(
            shared_link,
            serializer.validated_data["password"],
        )
        folder_id = request.query_params.get("folder_id")
        payload = _build_public_share_payload(
            request,
            shared_link,
            folder_id=folder_id,
            unlocked=True,
        )
        return Response({"unlock_token": unlock_token, **payload})


class PublicShareLinkPreviewView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PublicShareReadThrottle]

    def get(self, request, raw_token: str):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        DrivePublicShareService.require_unlocked(
            shared_link,
            _extract_unlock_token(request),
        )
        file_id = request.query_params.get("file_id") or None
        raw_inline = request.query_params.get("inline")
        inline = raw_inline not in {"0", "false", "False"}

        try:
            payload = DrivePublicShareService.build_public_preview_url(
                shared_link,
                file_id=file_id,
                inline=inline,
            )
        except StorageError:
            return Response(
                {"detail": "Could not generate preview link right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload)


class PublicShareLinkDownloadView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PublicShareDownloadThrottle]

    def get(self, request, raw_token: str):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        DrivePublicShareService.require_unlocked(
            shared_link,
            _extract_unlock_token(request),
        )
        file_id = request.query_params.get("file_id") or None

        if shared_link.shared_file_id or file_id:
            try:
                payload = DrivePublicShareService.build_public_file_download_url(
                    shared_link,
                    file_id=file_id,
                )
            except StorageError:
                return Response(
                    {"detail": "Could not generate download link right now."},
                    status=status.HTTP_502_BAD_GATEWAY,
                )
            return Response(payload)

        folder_id = request.query_params.get("folder_id") or None
        try:
            zip_stream, zip_filename = (
                DrivePublicShareService.build_shared_folder_zip_stream(
                    shared_link,
                    folder_id=folder_id,
                )
            )
        except ZipBusyError:
            resp = Response(
                {"detail": "Too many concurrent ZIP downloads. Please retry shortly."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
            resp["Retry-After"] = "5"
            return resp
        except StorageError:
            return Response(
                {"detail": "Could not prepare folder ZIP download right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        ascii_name, utf8_name = sanitize_disposition_filename(zip_filename)
        response = StreamingHttpResponse(zip_stream, content_type="application/zip")
        response["Content-Disposition"] = (
            f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'
        )
        response["X-Accel-Buffering"] = "no"
        return response


class PublicShareZipExportCreateView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PublicShareZipThrottle]

    def post(self, request, raw_token: str):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        DrivePublicShareService.require_unlocked(
            shared_link,
            _extract_unlock_token(request),
        )
        folder_id = (
            request.query_params.get("folder_id")
            or (request.data.get("folder_id") if isinstance(request.data, dict) else None)
            or None
        )
        job = DrivePublicShareService.create_zip_export_job(
            shared_link,
            folder_id=folder_id,
        )
        return Response(
            _serialize_zip_export_job(job),
            status=status.HTTP_202_ACCEPTED,
        )


class PublicShareZipExportStatusView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [PublicShareReadThrottle]

    def get(self, request, raw_token: str, job_id: UUID):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        DrivePublicShareService.require_unlocked(
            shared_link,
            _extract_unlock_token(request),
        )
        job = ZipExportJob.objects.filter(
            pk=job_id,
            share_link=shared_link,
        ).first()
        if not job:
            return Response(
                {"detail": "ZIP export job not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            payload = _serialize_zip_export_job(job)
        except StorageError:
            return Response(
                {"detail": "Could not generate download link right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload)


# ------------------------------------------------------------------
# User-to-User Sharing Views (Permission-based, no password required)
# ------------------------------------------------------------------


def _parse_optional_resource_uuids(request) -> tuple[UUID | None, UUID | None]:
    raw_folder_id = request.query_params.get("folder_id")
    raw_file_id = request.query_params.get("file_id")

    folder_uuid: UUID | None = None
    file_uuid: UUID | None = None

    if raw_folder_id:
        try:
            folder_uuid = UUID(str(raw_folder_id))
        except (ValueError, TypeError) as exc:
            raise ValidationError({"folder_id": "Invalid folder UUID."}) from exc

    if raw_file_id:
        try:
            file_uuid = UUID(str(raw_file_id))
        except (ValueError, TypeError) as exc:
            raise ValidationError({"file_id": "Invalid file UUID."}) from exc

    if folder_uuid and file_uuid:
        raise ValidationError("Provide either a folder ID or a file ID, not both.")

    return folder_uuid, file_uuid


class ShareUserSearchView(BaseDriveView):
    throttle_classes = [UserSearchThrottle]

    def get(self, request):
        query = request.query_params.get("q") or ""
        folder_uuid, file_uuid = _parse_optional_resource_uuids(request)

        qs = DriveUserShareService.search_users_for_sharing(
            request.user,
            query=query,
            shared_folder_id=folder_uuid,
            shared_file_id=file_uuid,
        )
        page_size = parse_page_size(request, default=15, max_size=50)
        search_ctx = compute_filter_context_hash(
            {"q": query, "folder_id": folder_uuid, "file_id": file_uuid}
        )
        page = paginate_queryset_cursor(
            qs,
            spec=USER_SEARCH_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
            context_key=search_ctx,
        )
        return Response(
            {
                "users": ShareUserSearchResultSerializer(
                    page.items,
                    many=True,
                    context={"request": request, "search_query": query},
                ).data,
                "pagination": page.to_meta(),
            }
        )


class UserShareCreateView(BaseDriveView):
    throttle_classes = [ShareCreateThrottle, BulkShareThrottle]

    def post(self, request):
        serializer = CreateUserShareSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            shares = DriveUserShareService.create_shares(
                request.user,
                shared_folder_id=data.get("folder_id"),
                shared_file_id=data.get("file_id"),
                recipient_ids=data.get("recipient_ids"),
                recipient_identifiers=data.get("recipients"),
                permission=data.get("permission", "download"),
                expires_in=(
                    timedelta(seconds=data["expires_in"])
                    if data.get("expires_in") is not None
                    else None
                ),
            )
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages)

        return Response(
            {
                "detail": (
                    f"Shared with {len(shares)} "
                    f"{'user' if len(shares) == 1 else 'users'}."
                ),
                "shares": OwnerUserShareSerializer(
                    shares,
                    many=True,
                    context={"request": request},
                ).data,
            },
            status=status.HTTP_201_CREATED,
        )


class ResourceShareAccessListView(BaseDriveView):
    def get(self, request):
        folder_uuid, file_uuid = _parse_optional_resource_uuids(request)
        if not folder_uuid and not file_uuid:
            raise ValidationError("Provide either 'folder_id' or 'file_id'.")

        include_inactive = request.query_params.get("include_inactive") in {
            "1",
            "true",
            "True",
        }
        qs = DriveUserShareService.get_resource_shares_queryset(
            request.user,
            shared_folder_id=folder_uuid,
            shared_file_id=file_uuid,
            include_inactive=include_inactive,
        )
        page_size = parse_page_size(request, default=20, max_size=100)
        access_ctx = compute_filter_context_hash(
            {
                "folder_id": folder_uuid,
                "file_id": file_uuid,
                "include_inactive": include_inactive,
            }
        )
        page = paginate_queryset_cursor(
            qs,
            spec=USER_SHARE_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
            context_key=access_ctx,
        )
        return Response(
            {
                "shares": OwnerUserShareSerializer(
                    page.items,
                    many=True,
                    context={"request": request},
                ).data,
                "pagination": page.to_meta(),
            }
        )


class SharedWithMeListView(BaseDriveView):
    def get(self, request):
        qs = DriveUserShareService.get_shared_with_me_queryset(
            request.user,
            item_type=request.query_params.get("item_type"),
            permission=request.query_params.get("permission"),
            search_query=request.query_params.get("q"),
        )
        page_size = parse_page_size(request, default=20, max_size=100)
        with_me_ctx = compute_filter_context_hash(
            {
                "item_type": request.query_params.get("item_type"),
                "permission": request.query_params.get("permission"),
                "q": request.query_params.get("q"),
            }
        )
        page = paginate_queryset_cursor(
            qs,
            spec=USER_SHARE_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
            context_key=with_me_ctx,
        )
        return Response(
            {
                "shares": RecipientUserShareSerializer(
                    page.items,
                    many=True,
                    context={"request": request},
                ).data,
                "pagination": page.to_meta(),
            }
        )


class SharedByMeListView(BaseDriveView):
    def get(self, request):
        raw_include_inactive = request.query_params.get("include_inactive")
        if raw_include_inactive is None:
            include_inactive = True
        else:
            include_inactive = raw_include_inactive in {"1", "true", "True"}

        qs = DriveUserShareService.get_shared_by_me_queryset(
            request.user,
            include_inactive=include_inactive,
            status_filter=request.query_params.get("status"),
            item_type=request.query_params.get("item_type"),
            permission=request.query_params.get("permission"),
            search_query=request.query_params.get("q"),
        )
        page_size = parse_page_size(request, default=20, max_size=100)
        by_me_ctx = compute_filter_context_hash(
            {
                "include_inactive": include_inactive,
                "status": request.query_params.get("status"),
                "item_type": request.query_params.get("item_type"),
                "permission": request.query_params.get("permission"),
                "q": request.query_params.get("q"),
            }
        )
        page = paginate_queryset_cursor(
            qs,
            spec=USER_SHARE_SPEC,
            cursor=request.query_params.get("cursor"),
            page_size=page_size,
            cursor_param="cursor",
            context_key=by_me_ctx,
        )
        return Response(
            {
                "shares": OwnerUserShareSerializer(
                    page.items,
                    many=True,
                    context={"request": request},
                ).data,
                "pagination": page.to_meta(),
                "summary": DriveUserShareService.get_shared_by_me_summary(request.user),
            }
        )


class OwnerUserShareDetailView(BaseDriveView):
    def get_throttles(self):
        if self.request.method == "PATCH":
            return [ShareUpdateThrottle()]
        if self.request.method == "DELETE":
            return [ShareRevokeThrottle()]
        return super().get_throttles()

    def patch(self, request, share_id: UUID):
        serializer = UpdateUserShareSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
            share = DriveUserShareService.update_share(
                request.user,
                share_id=share_id,
                permission=data.get("permission"),
                update_expires="expires_in" in data,
                expires_in=(
                    timedelta(seconds=data["expires_in"])
                    if data.get("expires_in") is not None
                    else None
                ),
            )
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.messages)

        return Response(
            {
                "detail": "Share updated.",
                "share": OwnerUserShareSerializer(
                    share,
                    context={"request": request},
                ).data,
            }
        )

    def delete(self, request, share_id: UUID):
        DriveUserShareService.delete_share(request.user, share_id=share_id)
        return Response({"detail": "Share removed."})


class OwnerUserShareRevokeView(BaseDriveView):
    throttle_classes = [ShareRevokeThrottle]

    def post(self, request, share_id: UUID):
        share = DriveUserShareService.revoke_share(request.user, share_id=share_id)
        return Response(
            {
                "detail": "Access revoked.",
                "share": OwnerUserShareSerializer(
                    share,
                    context={"request": request},
                ).data,
            }
        )


class OwnerUserShareBulkRevokeView(BaseDriveView):
    throttle_classes = [ShareRevokeThrottle]

    def post(self, request):
        serializer = BulkRevokeUserSharesSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        revoked_count = DriveUserShareService.bulk_revoke_shares(
            request.user,
            share_ids=data.get("share_ids"),
            shared_folder_id=data.get("folder_id"),
            shared_file_id=data.get("file_id"),
        )
        return Response(
            {
                "detail": (
                    f"Revoked {revoked_count} "
                    f"{'share' if revoked_count == 1 else 'shares'}."
                ),
                "revoked_count": revoked_count,
            }
        )


class SharedWithMeItemDetailView(BaseDriveView):
    def get(self, request, share_id: UUID):
        share = DriveUserShareService.get_accessible_share(
            request.user,
            share_id=share_id,
        )
        share_data = RecipientUserShareSerializer(
            share,
            context={"request": request},
        ).data

        if share.shared_file_id:
            file_obj = DriveUserShareService.resolve_shared_file(share)
            return Response(
                {
                    "share": share_data,
                    "item_type": "file",
                    "file": PublicSharedFileSerializer(file_obj).data,
                }
            )

        current_folder, breadcrumbs = DriveUserShareService.resolve_shared_folder(
            share,
            folder_id=request.query_params.get("folder_id"),
        )
        subfolders = Folder.objects.filter(
            owner_id=share.owner_id,
            parent=current_folder,
            is_trashed=False,
        )
        files = FileObject.objects.filter(
            owner_id=share.owner_id,
            folder=current_folder,
            status=FileObject.Status.COMPLETED,
            is_trashed=False,
        )

        search_q = (request.query_params.get("q") or "").strip()
        if search_q:
            subfolders = subfolders.filter(name__icontains=search_q)
            files = files.filter(original_name__icontains=search_q)

        folders_page, files_page = _paginate_dual_collections(
            request,
            subfolders,
            files,
            folders_spec=FOLDER_NAME_SPEC,
            files_spec=FILE_CREATED_SPEC,
        )

        return Response(
            {
                "share": share_data,
                "item_type": "folder",
                "root_folder": PublicSharedFolderSerializer(share.shared_folder).data,
                "folder": PublicSharedFolderSerializer(current_folder).data,
                "breadcrumbs": breadcrumbs,
                "folders": PublicSharedFolderSerializer(
                    folders_page.items, many=True
                ).data,
                "files": PublicSharedFileSerializer(files_page.items, many=True).data,
                "pagination": {
                    "folders": folders_page.to_meta(),
                    "files": files_page.to_meta(),
                },
            }
        )


class SharedWithMePreviewView(BaseDriveView):
    def get(self, request, share_id: UUID):
        share = DriveUserShareService.get_accessible_share(
            request.user,
            share_id=share_id,
        )
        file_id = request.query_params.get("file_id") or None
        raw_inline = request.query_params.get("inline")
        inline = raw_inline not in {"0", "false", "False"}

        try:
            payload = DriveUserShareService.build_shared_preview_url(
                share,
                file_id=file_id,
                inline=inline,
            )
        except StorageError:
            return Response(
                {"detail": "Could not generate preview link right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload)


class SharedWithMeDownloadView(BaseDriveView):
    def get(self, request, share_id: UUID):
        share = DriveUserShareService.get_accessible_share(
            request.user,
            share_id=share_id,
        )
        file_id = request.query_params.get("file_id") or None

        if share.shared_file_id or file_id:
            try:
                payload = DriveUserShareService.build_shared_file_download_url(
                    share,
                    file_id=file_id,
                )
            except StorageError:
                return Response(
                    {"detail": "Could not generate download link right now."},
                    status=status.HTTP_502_BAD_GATEWAY,
                )
            return Response(payload)

        folder_id = request.query_params.get("folder_id") or None
        try:
            zip_stream, zip_filename = (
                DriveUserShareService.build_shared_folder_zip_stream(
                    share,
                    folder_id=folder_id,
                )
            )
        except ZipBusyError:
            resp = Response(
                {"detail": "Too many concurrent ZIP downloads. Please retry shortly."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
            resp["Retry-After"] = "5"
            return resp
        except StorageError:
            return Response(
                {"detail": "Could not prepare folder ZIP download right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        ascii_name, utf8_name = sanitize_disposition_filename(zip_filename)
        response = StreamingHttpResponse(zip_stream, content_type="application/zip")
        response["Content-Disposition"] = (
            f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'
        )
        response["X-Accel-Buffering"] = "no"
        return response


class SharedWithMeZipExportCreateView(BaseDriveView):
    def post(self, request, share_id: UUID):
        share = DriveUserShareService.get_accessible_share(
            request.user,
            share_id=share_id,
        )
        folder_id = (
            request.query_params.get("folder_id")
            or (request.data.get("folder_id") if isinstance(request.data, dict) else None)
            or None
        )
        job = DriveUserShareService.create_zip_export_job(
            request.user,
            share,
            folder_id=folder_id,
        )
        return Response(
            _serialize_zip_export_job(job),
            status=status.HTTP_202_ACCEPTED,
        )


class SharedWithMeZipExportStatusView(BaseDriveView):
    def get(self, request, share_id: UUID, job_id: UUID):
        share = DriveUserShareService.get_accessible_share(
            request.user,
            share_id=share_id,
        )
        job = ZipExportJob.objects.filter(
            pk=job_id,
            user_share=share,
            requested_by=request.user,
        ).first()
        if not job:
            return Response(
                {"detail": "ZIP export job not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            payload = _serialize_zip_export_job(job)
        except StorageError:
            return Response(
                {"detail": "Could not generate download link right now."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(payload)