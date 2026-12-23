from django.contrib import admin
from drive.models import (
    FileObject,
    Folder,
    PendingStorageCleanup,
    ShareLink,
    UserShare,
    ZipExportJob,
)


@admin.register(Folder)
class FolderAdmin(admin.ModelAdmin):
    list_display = ("name", "owner", "parent", "is_root", "is_starred", "is_trashed", "created_at")
    list_filter = ("is_root", "is_starred", "is_trashed")
    search_fields = ("name", "owner__email", "owner__username")


@admin.register(FileObject)
class FileObjectAdmin(admin.ModelAdmin):
    list_display = (
        "original_name",
        "owner",
        "folder",
        "size",
        "status",
        "is_starred",
        "is_trashed",
        "created_at",
    )
    list_filter = ("status", "is_starred", "is_trashed")
    search_fields = ("original_name", "object_key", "owner__email")
    
@admin.register(ShareLink)
class ShareLinkAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "created_by",
        "shared_folder",
        "shared_file",
        "is_active",
        "is_password_protected",
        "allow_download",
        "expires_at",
        "revoked_at",
        "created_at",
    )
    list_filter = ("allow_download", "revoked_at", "expires_at", "created_at")
    search_fields = (
        "created_by__email",
        "created_by__username",
        "shared_folder__name",
        "shared_file__original_name",
    )
    exclude = ("token_hash", "token_encrypted", "password")


@admin.register(UserShare)
class UserShareAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "owner",
        "recipient",
        "shared_folder",
        "shared_file",
        "permission",
        "is_active",
        "expires_at",
        "revoked_at",
        "created_at",
    )
    list_filter = ("permission", "revoked_at", "expires_at", "created_at")
    search_fields = (
        "owner__email",
        "owner__username",
        "recipient__email",
        "recipient__username",
        "shared_folder__name",
        "shared_file__original_name",
    )
    raw_id_fields = ("owner", "recipient", "shared_folder", "shared_file")


@admin.register(PendingStorageCleanup)
class PendingStorageCleanupAdmin(admin.ModelAdmin):
    list_display = ("action", "object_key", "status", "attempts", "next_retry_at", "updated_at")
    list_filter = ("action", "status")
    search_fields = ("object_key", "upload_id")


@admin.register(ZipExportJob)
class ZipExportJobAdmin(admin.ModelAdmin):
    list_display = ("id", "status", "folder", "zip_filename", "zip_size", "expires_at", "created_at")
    list_filter = ("status",)
    raw_id_fields = ("folder", "requested_by", "share_link", "user_share")
