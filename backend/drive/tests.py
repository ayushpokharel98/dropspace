from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APIClient

from drive.models import FileObject, Folder

User = get_user_model()


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    DRIVE_USER_QUOTA_BYTES=50 * 1024 * 1024,  # 50 MiB for quota tests
    DRIVE_MULTIPART_THRESHOLD_BYTES=10 * 1024 * 1024,  # 10 MiB
    DRIVE_DEFAULT_PART_SIZE_BYTES=5 * 1024 * 1024,  # 5 MiB
)
class DriveSystemTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="alice",
            email="alice@example.com",
            first_name="Alice",
            last_name="Smith",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.other_user = User.objects.create_user(
            username="bob",
            email="bob@example.com",
            first_name="Bob",
            last_name="Jones",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_root_creation_and_protection(self):
        res = self.client.get("/api/drive/folders/root/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        root_id = res.data["folder"]["id"]
        self.assertEqual(res.data["folder"]["name"], "My Drive")
        self.assertTrue(res.data["folder"]["is_root"])
        self.assertEqual(len(res.data["breadcrumbs"]), 1)

        # Root cannot be renamed, trashed, or deleted
        self.assertEqual(
            self.client.patch(
                f"/api/drive/folders/{root_id}/", {"name": "Hacked"}, format="json"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.client.post(f"/api/drive/folders/{root_id}/trash/").status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.client.delete(f"/api/drive/folders/{root_id}/").status_code,
            status.HTTP_403_FORBIDDEN,
        )

    def test_nested_folders_breadcrumbs_and_cycle_prevention(self):
        work_res = self.client.post(
            "/api/drive/folders/", {"name": "Work"}, format="json"
        )
        self.assertEqual(work_res.status_code, status.HTTP_201_CREATED)
        work_id = work_res.data["id"]

        sub_res = self.client.post(
            "/api/drive/folders/",
            {"name": "2026", "parent_id": work_id},
            format="json",
        )
        self.assertEqual(sub_res.status_code, status.HTTP_201_CREATED)
        sub_id = sub_res.data["id"]

        # Breadcrumbs: My Drive > Work > 2026
        contents = self.client.get(f"/api/drive/folders/{sub_id}/")
        self.assertEqual(contents.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [c["name"] for c in contents.data["breadcrumbs"]],
            ["My Drive", "Work", "2026"],
        )

        # Cycle check: cannot move Work into 2026
        cycle_res = self.client.patch(
            f"/api/drive/folders/{work_id}/",
            {"parent_id": sub_id},
            format="json",
        )
        self.assertEqual(cycle_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Cross-user isolation: Bob cannot see Alice's folder
        bob_client = APIClient()
        bob_client.force_authenticate(user=self.other_user)
        self.assertEqual(
            bob_client.get(f"/api/drive/folders/{work_id}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )

    @patch("drive.services.ensure_bucket_ready")
    @patch("drive.services.generate_upload_url", return_value="https://s3.local/put")
    @patch("drive.services.get_object_metadata", return_value={"ContentLength": 1024})
    def test_single_put_upload_and_duplicate_auto_rename(
        self, _mock_head, _mock_put_url, _mock_bucket
    ):
        for expected_name in ["notes.txt", "notes (1).txt"]:
            init_res = self.client.post(
                "/api/drive/uploads/initiate/",
                {
                    "folder_id": "root",
                    "filename": "notes.txt",
                    "size": 1024,
                    "mime_type": "text/plain",
                },
                format="json",
            )
            self.assertEqual(init_res.status_code, status.HTTP_201_CREATED)
            self.assertEqual(init_res.data["mode"], "single")
            self.assertEqual(init_res.data["filename"], expected_name)

            comp_res = self.client.post(
                f"/api/drive/uploads/{init_res.data['file_id']}/complete/",
                {},
                format="json",
            )
            self.assertEqual(comp_res.status_code, status.HTTP_200_OK)
            self.assertEqual(comp_res.data["file"]["name"], expected_name)
            self.assertEqual(comp_res.data["storage"]["used_bytes"], 1024 if expected_name == "notes.txt" else 2048)

    @patch("drive.services.ensure_bucket_ready")
    @patch("drive.services.create_multipart_upload", return_value="mp-upload-123")
    @patch(
        "drive.services.generate_part_upload_url",
        side_effect=lambda **kw: f"https://s3.local/part/{kw['part_number']}",
    )
    @patch(
        "drive.services.list_uploaded_parts",
        return_value=[
            {"PartNumber": 1, "ETag": '"etag1"', "Size": 5 * 1024 * 1024},
            {"PartNumber": 2, "ETag": '"etag2"', "Size": 5 * 1024 * 1024},
            {"PartNumber": 3, "ETag": '"etag3"', "Size": 2 * 1024 * 1024},
        ],
    )
    @patch("drive.services.complete_multipart_upload", return_value={})
    @patch(
        "drive.services.get_object_metadata",
        return_value={"ContentLength": 12 * 1024 * 1024},
    )
    def test_multipart_upload_resume_and_completion(
        self,
        _mock_head,
        mock_complete_mp,
        _mock_list_parts,
        _mock_part_url,
        _mock_create_mp,
        _mock_bucket,
    ):
        size = 12 * 1024 * 1024  # 12 MiB -> 3 parts of 5, 5, 2 MiB
        init_res = self.client.post(
            "/api/drive/uploads/initiate/",
            {
                "folder_id": "root",
                "filename": "archive.zip",
                "size": size,
                "mime_type": "application/zip",
            },
            format="json",
        )
        self.assertEqual(init_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(init_res.data["mode"], "multipart")
        self.assertEqual(init_res.data["total_parts"], 3)
        file_id = init_res.data["file_id"]

        # Batch part URL request
        urls_res = self.client.post(
            f"/api/drive/uploads/{file_id}/part-url/",
            {"part_numbers": [1, 2, 3]},
            format="json",
        )
        self.assertEqual(urls_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(urls_res.data["urls"]), 3)

        # Resume query returns uploaded parts from storage
        parts_res = self.client.get(f"/api/drive/uploads/{file_id}/parts/")
        self.assertEqual(parts_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(parts_res.data["uploaded_parts"]), 3)

        # Complete even if client omitted ETags (reconciled via list_uploaded_parts)
        done_res = self.client.post(
            f"/api/drive/uploads/{file_id}/complete/",
            {"parts": []},
            format="json",
        )
        self.assertEqual(done_res.status_code, status.HTTP_200_OK)
        mock_complete_mp.assert_called_once()
        self.assertEqual(done_res.data["file"]["size"], size)

    @patch("drive.tasks.dispatch_storage_cleanup")
    @patch("drive.services.generate_download_url", return_value="https://s3.local/dl")
    def test_trash_restore_permanent_delete_and_safe_download(
        self, mock_dl_url, mock_cleanup
    ):
        root = self.client.get("/api/drive/folders/root/").data["folder"]
        folder = Folder.objects.create(
            owner=self.user, parent_id=root["id"], name="Photos"
        )
        svg_file = FileObject.objects.create(
            owner=self.user,
            folder=folder,
            original_name="vector.svg",
            object_key="users/1/files/a.svg",
            mime_type="image/svg+xml",
            size=500,
            status=FileObject.Status.COMPLETED,
        )

        # SVG inline request must be forced to attachment (inline=False)
        dl_res = self.client.get(f"/api/drive/files/{svg_file.id}/download/?inline=1")
        self.assertEqual(dl_res.status_code, status.HTTP_200_OK)
        self.assertFalse(dl_res.data["inline"])
        _, kwargs = mock_dl_url.call_args
        self.assertFalse(kwargs["inline"])

        # Trashing parent folder trashes descendants and lists only top-level folder in Trash
        self.assertEqual(
            self.client.post(f"/api/drive/folders/{folder.id}/trash/").status_code,
            status.HTTP_200_OK,
        )
        svg_file.refresh_from_db()
        self.assertTrue(svg_file.is_trashed)

        trash_res = self.client.get("/api/drive/trash/")
        self.assertEqual(len(trash_res.data["folders"]), 1)
        self.assertEqual(len(trash_res.data["files"]), 0)

        # Restore folder brings back file
        self.assertEqual(
            self.client.post(f"/api/drive/folders/{folder.id}/restore/").status_code,
            status.HTTP_200_OK,
        )
        svg_file.refresh_from_db()
        self.assertFalse(svg_file.is_trashed)

        # Trash again and Empty Trash
        self.client.post(f"/api/drive/folders/{folder.id}/trash/")
        with self.captureOnCommitCallbacks(execute=True):
            empty_res = self.client.delete("/api/drive/trash/")
        self.assertEqual(empty_res.status_code, status.HTTP_200_OK)
        self.assertEqual(empty_res.data["purged_files"], 1)
        mock_cleanup.assert_called_once()
