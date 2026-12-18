from django.contrib import admin
from drive.models import FileObject, Folder, ShareLink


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
    
admin.site.register(ShareLink)
