from uuid import UUID

from django.conf import settings
from django.db.models import Q
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from api.storage import StorageError
from drive.models import FileObject, Folder, ShareLink
from drive.permissions import IsVerifiedUser
from drive.serializers import (
    CompleteUploadSerializer,
    CreateFolderSerializer,
    FileObjectSerializer,
    FolderSerializer,
    InitiateUploadSerializer,
    PartUrlsRequestSerializer,
    UpdateFileSerializer,
    UpdateFolderSerializer,
    OwnerShareLinkSerializer,
    PublicShareLinkSerializer,
    CreatePublicLinkSerializer,
)
from drive.services import (
    DriveFileService,
    DriveFolderService,
    DriveUploadService,
    collect_descendant_folder_ids,
    get_breadcrumbs,
    get_or_create_root_folder,
    get_storage_usage,
    resolve_folder_for_user,
    DrivePublicShareService,
)

from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils.timezone import timedelta
from rest_framework import serializers

class BaseDriveView(APIView):
    permission_classes = [IsAuthenticated, IsVerifiedUser]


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
        ).order_by("name")

        files = (
            FileObject.objects.select_related("folder")
            .filter(
                owner=request.user,
                folder=folder,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
            )
            .order_by("-created_at")
        )

        return Response(
            {
                "folder": FolderSerializer(folder).data,
                "breadcrumbs": get_breadcrumbs(folder),
                "folders": FolderSerializer(subfolders, many=True).data,
                "files": FileObjectSerializer(files, many=True).data,
                "storage": get_storage_usage(request.user),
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

        qs = Folder.objects.filter(owner=request.user, is_trashed=False).order_by(
            "-is_root", "name"
        )
        if excluded_ids:
            qs = qs.exclude(id__in=excluded_ids)

        return Response({"folders": FolderSerializer(qs, many=True).data})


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
        ).order_by("name")
        files = (
            FileObject.objects.select_related("folder")
            .filter(
                owner=request.user,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
                is_starred=True,
            )
            .order_by("-updated_at")
        )
        return Response(
            {
                "folders": FolderSerializer(folders, many=True).data,
                "files": FileObjectSerializer(files, many=True).data,
            }
        )


class RecentsListView(BaseDriveView):
    def get(self, request):
        files = (
            FileObject.objects.select_related("folder")
            .filter(
                owner=request.user,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
            )
            .order_by("-updated_at")[:50]
        )
        return Response({"files": FileObjectSerializer(files, many=True).data})


class SearchDriveView(BaseDriveView):
    def get(self, request):
        query = (request.query_params.get("q") or "").strip()
        if not query:
            return Response({"folders": [], "files": []})

        folders = Folder.objects.filter(
            owner=request.user,
            is_root=False,
            is_trashed=False,
            name__icontains=query,
        ).order_by("name")[:30]

        files = (
            FileObject.objects.select_related("folder")
            .filter(
                owner=request.user,
                status=FileObject.Status.COMPLETED,
                is_trashed=False,
                original_name__icontains=query,
            )
            .order_by("-updated_at")[:50]
        )
        return Response(
            {
                "folders": FolderSerializer(folders, many=True).data,
                "files": FileObjectSerializer(files, many=True).data,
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
            .order_by("-trashed_at")
        )

        # Show trashed files whose parent folder is NOT trashed
        files = (
            FileObject.objects.select_related("folder")
            .filter(
                owner=request.user,
                status=FileObject.Status.COMPLETED,
                is_trashed=True,
                folder__is_trashed=False,
            )
            .order_by("-trashed_at")
        )

        return Response(
            {
                "folders": FolderSerializer(folders, many=True).data,
                "files": FileObjectSerializer(files, many=True).data,
                "retention_days": int(
                    getattr(settings, "DRIVE_TRASH_RETENTION_DAYS", 30)
                ),
                "storage": get_storage_usage(request.user),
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

        links = DrivePublicShareService.list_owner_links(
            request.user,
            shared_folder_id=folder_uuid,
            shared_file_id=file_uuid,
        )
        return Response(
            {
                "links": OwnerShareLinkSerializer(
                    links,
                    many=True,
                    context={"request": request},
                ).data
            }
        )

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


class PublicShareLinkDetailView(APIView):
    permission_classes = [AllowAny]

    def get(self, request, raw_token: str):
        shared_link = DrivePublicShareService.get_active_link_by_token(raw_token)
        return Response(
            {
                "link": PublicShareLinkSerializer(
                    shared_link,
                    context={"request": request},
                ).data
            }
        )