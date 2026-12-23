from django.urls import path
from drive.views import (
    FileDetailView,
    FileDownloadView,
    FileRestoreView,
    FileTrashView,
    FolderContentsView,
    FolderCreateView,
    FolderDetailView,
    FolderRestoreView,
    FolderTrashView,
    FolderTreeView,
    RecentsListView,
    SearchDriveView,
    StarredListView,
    StorageQuotaView,
    TrashListView,
    UploadAbortView,
    UploadCompleteView,
    UploadInitiateView,
    UploadPartsStatusView,
    UploadPartUrlsView,
    CreatePublicLinkView,
    OwnerShareLinkDetailView,
    OwnerShareLinkRevokeView,
    PublicShareLinkDetailView,
    PublicShareLinkVerifyView,
    PublicShareLinkPreviewView,
    PublicShareLinkDownloadView,
    ShareUserSearchView,
    UserShareCreateView,
    ResourceShareAccessListView,
    SharedWithMeListView,
    SharedByMeListView,
    OwnerUserShareDetailView,
    OwnerUserShareRevokeView,
    OwnerUserShareBulkRevokeView,
    SharedWithMeItemDetailView,
    SharedWithMePreviewView,
    SharedWithMeDownloadView,
)

urlpatterns = [
    path("quota/", StorageQuotaView.as_view(), name="drive-quota"),
    path("starred/", StarredListView.as_view(), name="drive-starred"),
    path("recent/", RecentsListView.as_view(), name="drive-recent"),
    path("search/", SearchDriveView.as_view(), name="drive-search"),
    path("trash/", TrashListView.as_view(), name="drive-trash"),
    # Folders
    path("folders/", FolderCreateView.as_view(), name="drive-folder-create"),
    path("folders/tree/", FolderTreeView.as_view(), name="drive-folder-tree"),
    path("folders/root/", FolderContentsView.as_view(), name="drive-folder-root"),
    path(
        "folders/<uuid:folder_id>/",
        FolderDetailView.as_view(),
        name="drive-folder-detail",
    ),
    path(
        "folders/<uuid:folder_id>/contents/",
        FolderContentsView.as_view(),
        name="drive-folder-contents",
    ),
    path(
        "folders/<uuid:folder_id>/trash/",
        FolderTrashView.as_view(),
        name="drive-folder-trash",
    ),
    path(
        "folders/<uuid:folder_id>/restore/",
        FolderRestoreView.as_view(),
        name="drive-folder-restore",
    ),
    # Files
    path("files/<uuid:file_id>/", FileDetailView.as_view(), name="drive-file-detail"),
    path(
        "files/<uuid:file_id>/trash/",
        FileTrashView.as_view(),
        name="drive-file-trash",
    ),
    path(
        "files/<uuid:file_id>/restore/",
        FileRestoreView.as_view(),
        name="drive-file-restore",
    ),
    path(
        "files/<uuid:file_id>/download/",
        FileDownloadView.as_view(),
        name="drive-file-download",
    ),
    # Uploads (Single PUT + Multipart + Resume + Abort)
    path(
        "uploads/initiate/", UploadInitiateView.as_view(), name="drive-upload-initiate"
    ),
    path(
        "uploads/<uuid:file_id>/part-url/",
        UploadPartUrlsView.as_view(),
        name="drive-upload-part-url",
    ),
    path(
        "uploads/<uuid:file_id>/parts/",
        UploadPartsStatusView.as_view(),
        name="drive-upload-parts-status",
    ),
    path(
        "uploads/<uuid:file_id>/complete/",
        UploadCompleteView.as_view(),
        name="drive-upload-complete",
    ),
    path(
        "uploads/<uuid:file_id>/abort/",
        UploadAbortView.as_view(),
        name="drive-upload-abort",
    ),
    # Sharing with Links
    path("share/public/", CreatePublicLinkView.as_view(), name="share_public_link"),
    path(
        "share/links/<uuid:link_id>/",
        OwnerShareLinkDetailView.as_view(),
        name="owner_share_link_detail",
    ),
    path(
        "share/links/<uuid:link_id>/revoke/",
        OwnerShareLinkRevokeView.as_view(),
        name="owner_share_link_revoke",
    ),
    path(
        "share/public/<str:raw_token>/",
        PublicShareLinkDetailView.as_view(),
        name="share_public_link_detail",
    ),
    path(
        "share/public/<str:raw_token>/verify/",
        PublicShareLinkVerifyView.as_view(),
        name="share_public_link_verify",
    ),
    path(
        "share/public/<str:raw_token>/preview/",
        PublicShareLinkPreviewView.as_view(),
        name="share_public_link_preview",
    ),
    path(
        "share/public/<str:raw_token>/download/",
        PublicShareLinkDownloadView.as_view(),
        name="share_public_link_download",
    ),
    # User-to-User Sharing (Permission-based, no password required)
    path(
        "share/users/",
        UserShareCreateView.as_view(),
        name="share_user_create",
    ),
    path(
        "share/users/search/",
        ShareUserSearchView.as_view(),
        name="share_user_search",
    ),
    path(
        "share/users/access/",
        ResourceShareAccessListView.as_view(),
        name="share_user_access_list",
    ),
    path(
        "share/users/with-me/",
        SharedWithMeListView.as_view(),
        name="share_with_me_list",
    ),
    path(
        "share/users/by-me/",
        SharedByMeListView.as_view(),
        name="share_by_me_list",
    ),
    path(
        "share/users/bulk-revoke/",
        OwnerUserShareBulkRevokeView.as_view(),
        name="share_user_bulk_revoke",
    ),
    path(
        "share/users/<uuid:share_id>/",
        OwnerUserShareDetailView.as_view(),
        name="share_user_detail",
    ),
    path(
        "share/users/<uuid:share_id>/revoke/",
        OwnerUserShareRevokeView.as_view(),
        name="share_user_revoke",
    ),
    path(
        "share/users/<uuid:share_id>/item/",
        SharedWithMeItemDetailView.as_view(),
        name="share_with_me_item",
    ),
    path(
        "share/users/<uuid:share_id>/preview/",
        SharedWithMePreviewView.as_view(),
        name="share_with_me_preview",
    ),
    path(
        "share/users/<uuid:share_id>/download/",
        SharedWithMeDownloadView.as_view(),
        name="share_with_me_download",
    ),
]
