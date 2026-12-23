import io
import zipfile
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import RequestFactory, TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from drive.crypto import decrypt_share_token
from drive.models import FileObject, Folder, ShareLink
from drive.serializers import OwnerShareLinkSerializer
from users.utils.action_tokens import hash_action_token

User = get_user_model()
TEST_FERNET_KEY = Fernet.generate_key().decode("utf-8")


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    DRIVE_USER_QUOTA_BYTES=50 * 1024 * 1024,  # 50 MiB for quota tests
    DRIVE_MULTIPART_THRESHOLD_BYTES=10 * 1024 * 1024,  # 10 MiB
    DRIVE_DEFAULT_PART_SIZE_BYTES=5 * 1024 * 1024,  # 5 MiB
    SHARE_LINK_ENCRYPTION_KEY=TEST_FERNET_KEY,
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

    @patch("drive.tasks.dispatch_pending_cleanups")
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
        from drive.models import PendingStorageCleanup
        self.assertTrue(
            PendingStorageCleanup.objects.filter(
                object_key=svg_file.object_key,
                status=PendingStorageCleanup.Status.PENDING,
            ).exists()
        )
        mock_cleanup.assert_called_once()

    def _create_sample_file(self, owner=None, name="report.pdf"):
        owner = owner or self.user
        root = Folder.objects.get_or_create(
            owner=owner,
            is_root=True,
            defaults={"name": "My Drive", "parent": None},
        )[0]
        return FileObject.objects.create(
            owner=owner,
            folder=root,
            original_name=name,
            object_key=f"users/{owner.pk}/files/{name}",
            mime_type="application/pdf",
            size=2048,
            status=FileObject.Status.COMPLETED,
        )

    def test_share_link_creation_encrypts_token_and_hides_db_secrets(self):
        sample_file = self._create_sample_file()

        res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(sample_file.id), "password": "secret-link-password"},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)

        raw_token = res.data["token"]
        link_data = res.data["link"]
        self.assertTrue(raw_token)
        self.assertEqual(raw_token, link_data["token"])
        self.assertTrue(link_data["is_password_protected"])

        for forbidden_key in ("token_hash", "token_encrypted", "password"):
            self.assertNotIn(forbidden_key, res.data)
            self.assertNotIn(forbidden_key, link_data)

        db_link = ShareLink.objects.get(pk=link_data["id"])
        self.assertNotEqual(db_link.token_hash, raw_token)
        self.assertEqual(db_link.token_hash, hash_action_token(raw_token))
        self.assertTrue(db_link.token_encrypted)
        self.assertNotEqual(db_link.token_encrypted, raw_token)
        self.assertEqual(decrypt_share_token(db_link.token_encrypted), raw_token)

    def test_share_link_copy_anytime_and_owner_isolation(self):
        sample_file = self._create_sample_file()

        create_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(sample_file.id)},
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        raw_token = create_res.data["token"]
        link_id = create_res.data["link"]["id"]

        # Fresh GET decrypts token_encrypted from DB and returns the same raw_token to owner
        list_res = self.client.get(
            f"/api/drive/share/public/?file_id={sample_file.id}"
        )
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(list_res.data["links"]), 1)
        fetched_link = list_res.data["links"][0]
        self.assertEqual(fetched_link["id"], link_id)
        self.assertEqual(fetched_link["token"], raw_token)
        for forbidden_key in ("token_hash", "token_encrypted", "password"):
            self.assertNotIn(forbidden_key, fetched_link)

        # Another authenticated user cannot list Alice's links
        bob_client = APIClient()
        bob_client.force_authenticate(user=self.other_user)
        bob_list_res = bob_client.get(
            f"/api/drive/share/public/?file_id={sample_file.id}"
        )
        self.assertEqual(bob_list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(bob_list_res.data["links"], [])

        # Defense-in-depth: OwnerShareLinkSerializer with another user's request returns token=None
        db_link = ShareLink.objects.select_related(
            "created_by", "shared_folder", "shared_file"
        ).get(pk=link_id)
        bob_request = RequestFactory().get("/")
        bob_request.user = self.other_user
        bob_serialized = OwnerShareLinkSerializer(
            db_link, context={"request": bob_request}
        ).data
        self.assertIsNone(bob_serialized["token"])

    def test_public_share_link_lookup_uses_hash_and_omits_tokens(self):
        sample_file = self._create_sample_file()
        create_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(sample_file.id)},
            format="json",
        )
        raw_token = create_res.data["token"]
        link_id = create_res.data["link"]["id"]

        anon_client = APIClient()
        pub_res = anon_client.get(f"/api/drive/share/public/{raw_token}/")
        self.assertEqual(pub_res.status_code, status.HTTP_200_OK)
        pub_link = pub_res.data["link"]
        self.assertEqual(pub_link["id"], link_id)
        self.assertEqual(pub_link["shared_by"], self.user.username)
        self.assertEqual(pub_link["shared_file"], sample_file.id)
        for forbidden_key in (
            "token",
            "token_hash",
            "token_encrypted",
            "password",
            "revoked_at",
        ):
            self.assertNotIn(forbidden_key, pub_link)

        # Trashing the target item makes the public endpoint return 404
        sample_file.is_trashed = True
        sample_file.save(update_fields=["is_trashed"])
        self.assertEqual(
            anon_client.get(f"/api/drive/share/public/{raw_token}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Restore target, then revoke link -> still 404
        sample_file.is_trashed = False
        sample_file.save(update_fields=["is_trashed"])
        db_link = ShareLink.objects.get(pk=link_id)
        db_link.revoked_at = timezone.now()
        db_link.save(update_fields=["revoked_at"])
        self.assertEqual(
            anon_client.get(f"/api/drive/share/public/{raw_token}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_share_link_multifernet_key_rotation(self):
        sample_file = self._create_sample_file()
        create_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(sample_file.id)},
            format="json",
        )
        raw_token = create_res.data["token"]

        new_key = Fernet.generate_key().decode("utf-8")
        with override_settings(
            SHARE_LINK_ENCRYPTION_KEY=f"{new_key},{TEST_FERNET_KEY}"
        ):
            list_res = self.client.get(
                f"/api/drive/share/public/?file_id={sample_file.id}"
            )
            self.assertEqual(list_res.status_code, status.HTTP_200_OK)
            self.assertEqual(list_res.data["links"][0]["token"], raw_token)

    def test_share_link_allow_download_flag_defaults_and_persists(self):
        file_default = self._create_sample_file(name="default.pdf")
        file_view_only = self._create_sample_file(name="viewonly.pdf")

        res_default = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(file_default.id)},
            format="json",
        )
        self.assertEqual(res_default.status_code, status.HTTP_201_CREATED)
        self.assertTrue(res_default.data["link"]["allow_download"])
        self.assertEqual(res_default.data["link"]["item_type"], "file")

        res_view_only = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(file_view_only.id), "allow_download": False},
            format="json",
        )
        self.assertEqual(res_view_only.status_code, status.HTTP_201_CREATED)
        self.assertFalse(res_view_only.data["link"]["allow_download"])

        owner_list = self.client.get(
            f"/api/drive/share/public/?file_id={file_view_only.id}"
        )
        self.assertEqual(owner_list.status_code, status.HTTP_200_OK)
        self.assertFalse(owner_list.data["links"][0]["allow_download"])

        anon_client = APIClient()
        pub_res = anon_client.get(
            f"/api/drive/share/public/{res_view_only.data['token']}/"
        )
        self.assertEqual(pub_res.status_code, status.HTTP_200_OK)
        self.assertFalse(pub_res.data["link"]["allow_download"])
        self.assertEqual(pub_res.data["item_type"], "file")
        self.assertEqual(pub_res.data["file"]["name"], "viewonly.pdf")

    @patch("drive.services.generate_download_url", return_value="https://s3.local/presigned")
    def test_public_file_preview_and_download_respect_allow_download(
        self, mock_dl_url
    ):
        root = Folder.objects.get_or_create(
            owner=self.user,
            is_root=True,
            defaults={"name": "My Drive", "parent": None},
        )[0]
        pdf_file = self._create_sample_file(name="guide.pdf")
        bin_file = FileObject.objects.create(
            owner=self.user,
            folder=root,
            original_name="firmware.bin",
            object_key="users/1/files/firmware.bin",
            mime_type="application/octet-stream",
            size=4096,
            status=FileObject.Status.COMPLETED,
        )

        # allow_download=True
        pdf_open_token = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(pdf_file.id), "allow_download": True},
            format="json",
        ).data["token"]

        # allow_download=False
        pdf_locked_token = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(pdf_file.id), "allow_download": False},
            format="json",
        ).data["token"]

        bin_locked_token = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(bin_file.id), "allow_download": False},
            format="json",
        ).data["token"]

        anon_client = APIClient()

        # Open PDF: preview & download succeed
        prev_ok = anon_client.get(f"/api/drive/share/public/{pdf_open_token}/preview/")
        self.assertEqual(prev_ok.status_code, status.HTTP_200_OK)
        self.assertTrue(prev_ok.data["inline"])
        dl_ok = anon_client.get(f"/api/drive/share/public/{pdf_open_token}/download/")
        self.assertEqual(dl_ok.status_code, status.HTTP_200_OK)
        self.assertFalse(dl_ok.data["inline"])
        self.assertEqual(dl_ok.data["url"], "https://s3.local/presigned")

        # View-only PDF: preview succeeds, download denied
        prev_vo = anon_client.get(
            f"/api/drive/share/public/{pdf_locked_token}/preview/"
        )
        self.assertEqual(prev_vo.status_code, status.HTTP_200_OK)
        dl_vo = anon_client.get(
            f"/api/drive/share/public/{pdf_locked_token}/download/"
        )
        self.assertEqual(dl_vo.status_code, status.HTTP_403_FORBIDDEN)

        # View-only non-previewable binary: both preview & download denied
        prev_bin = anon_client.get(
            f"/api/drive/share/public/{bin_locked_token}/preview/"
        )
        self.assertEqual(prev_bin.status_code, status.HTTP_403_FORBIDDEN)
        dl_bin = anon_client.get(
            f"/api/drive/share/public/{bin_locked_token}/download/"
        )
        self.assertEqual(dl_bin.status_code, status.HTTP_403_FORBIDDEN)
        self.assertTrue(mock_dl_url.called)

    @patch("drive.services.generate_download_url", return_value="https://s3.local/unlocked")
    def test_password_protected_public_share_unlock_flow(self, _mock_dl_url):
        sample_file = self._create_sample_file(name="secret.pdf")
        create_res = self.client.post(
            "/api/drive/share/public/",
            {
                "file_id": str(sample_file.id),
                "password": "my-secret-password",
                "allow_download": True,
            },
            format="json",
        )
        raw_token = create_res.data["token"]

        anon_client = APIClient()

        # Before unlock: hides file details
        initial_res = anon_client.get(f"/api/drive/share/public/{raw_token}/")
        self.assertEqual(initial_res.status_code, status.HTTP_200_OK)
        self.assertTrue(initial_res.data["requires_password"])
        self.assertFalse(initial_res.data["unlocked"])
        self.assertNotIn("file", initial_res.data)
        self.assertNotIn("folders", initial_res.data)
        self.assertNotIn("files", initial_res.data)

        # Preview & download rejected before unlock
        self.assertEqual(
            anon_client.get(f"/api/drive/share/public/{raw_token}/preview/").status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            anon_client.get(f"/api/drive/share/public/{raw_token}/download/").status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Wrong password rejected
        bad_verify = anon_client.post(
            f"/api/drive/share/public/{raw_token}/verify/",
            {"password": "wrong"},
            format="json",
        )
        self.assertEqual(bad_verify.status_code, status.HTTP_403_FORBIDDEN)

        # Correct password returns unlock_token and item payload
        ok_verify = anon_client.post(
            f"/api/drive/share/public/{raw_token}/verify/",
            {"password": "my-secret-password"},
            format="json",
        )
        self.assertEqual(ok_verify.status_code, status.HTTP_200_OK)
        self.assertTrue(ok_verify.data["unlocked"])
        self.assertEqual(ok_verify.data["file"]["name"], "secret.pdf")
        unlock_token = ok_verify.data["unlock_token"]

        headers = {"HTTP_X_SHARE_UNLOCK_TOKEN": unlock_token}
        unlocked_detail = anon_client.get(
            f"/api/drive/share/public/{raw_token}/", **headers
        )
        self.assertEqual(unlocked_detail.status_code, status.HTTP_200_OK)
        self.assertTrue(unlocked_detail.data["unlocked"])
        self.assertEqual(unlocked_detail.data["file"]["name"], "secret.pdf")

        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{raw_token}/preview/", **headers
            ).status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{raw_token}/download/", **headers
            ).status_code,
            status.HTTP_200_OK,
        )

    @patch("drive.services.generate_download_url", return_value="https://s3.local/nested")
    @patch("drive.services.get_object_body")
    def test_public_folder_share_navigation_isolation_and_zip_download(
        self, mock_get_body, _mock_dl_url
    ):
        root = Folder.objects.get_or_create(
            owner=self.user,
            is_root=True,
            defaults={"name": "My Drive", "parent": None},
        )[0]
        parent_private = Folder.objects.create(
            owner=self.user, parent=root, name="PrivateParent"
        )
        sibling_private = Folder.objects.create(
            owner=self.user, parent=parent_private, name="SiblingSecret"
        )
        shared_root = Folder.objects.create(
            owner=self.user, parent=parent_private, name="ProjectDocs"
        )
        sub_docs = Folder.objects.create(
            owner=self.user, parent=shared_root, name="Specs"
        )
        sub_empty = Folder.objects.create(
            owner=self.user, parent=shared_root, name="EmptySub"
        )
        trashed_sub = Folder.objects.create(
            owner=self.user,
            parent=shared_root,
            name="OldTrashed",
            is_trashed=True,
        )

        f_root = FileObject.objects.create(
            owner=self.user,
            folder=shared_root,
            original_name="readme.txt",
            object_key="users/1/files/readme.txt",
            mime_type="text/plain",
            size=12,
            status=FileObject.Status.COMPLETED,
        )
        f_sub = FileObject.objects.create(
            owner=self.user,
            folder=sub_docs,
            original_name="design.txt",
            object_key="users/1/files/design.txt",
            mime_type="text/plain",
            size=11,
            status=FileObject.Status.COMPLETED,
        )
        FileObject.objects.create(
            owner=self.user,
            folder=shared_root,
            original_name="deleted.txt",
            object_key="users/1/files/deleted.txt",
            mime_type="text/plain",
            size=7,
            is_trashed=True,
            status=FileObject.Status.COMPLETED,
        )
        FileObject.objects.create(
            owner=self.user,
            folder=trashed_sub,
            original_name="hidden.txt",
            object_key="users/1/files/hidden.txt",
            mime_type="text/plain",
            size=6,
            status=FileObject.Status.COMPLETED,
        )

        blob_map = {
            "users/1/files/readme.txt": b"hello world!",
            "users/1/files/design.txt": b"spec notes!",
        }
        mock_get_body.side_effect = lambda key: io.BytesIO(blob_map[key])

        token_allowed = self.client.post(
            "/api/drive/share/public/",
            {"folder_id": str(shared_root.id), "allow_download": True},
            format="json",
        ).data["token"]
        token_no_dl = self.client.post(
            "/api/drive/share/public/",
            {"folder_id": str(shared_root.id), "allow_download": False},
            format="json",
        ).data["token"]

        anon_client = APIClient()

        # Root shared folder listing
        root_res = anon_client.get(f"/api/drive/share/public/{token_allowed}/")
        self.assertEqual(root_res.status_code, status.HTTP_200_OK)
        self.assertEqual(root_res.data["item_type"], "folder")
        self.assertEqual(
            [c["name"] for c in root_res.data["breadcrumbs"]], ["ProjectDocs"]
        )
        self.assertEqual(
            {f["name"] for f in root_res.data["folders"]}, {"Specs", "EmptySub"}
        )
        self.assertEqual([f["name"] for f in root_res.data["files"]], ["readme.txt"])

        # Subfolder browsing keeps breadcrumbs scoped to ProjectDocs
        sub_res = anon_client.get(
            f"/api/drive/share/public/{token_allowed}/?folder_id={sub_docs.id}"
        )
        self.assertEqual(sub_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [c["name"] for c in sub_res.data["breadcrumbs"]], ["ProjectDocs", "Specs"]
        )
        self.assertEqual([f["name"] for f in sub_res.data["files"]], ["design.txt"])

        # Sibling, parent, and trashed folders are inaccessible
        for forbidden_id in (parent_private.id, sibling_private.id, trashed_sub.id):
            self.assertEqual(
                anon_client.get(
                    f"/api/drive/share/public/{token_allowed}/?folder_id={forbidden_id}"
                ).status_code,
                status.HTTP_404_NOT_FOUND,
            )

        # Preview & download individual file inside nested subfolder
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{token_allowed}/preview/?file_id={f_sub.id}"
            ).status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{token_allowed}/download/?file_id={f_sub.id}"
            ).status_code,
            status.HTTP_200_OK,
        )

        # Full shared folder ZIP download
        zip_res = anon_client.get(f"/api/drive/share/public/{token_allowed}/download/")
        self.assertEqual(zip_res.status_code, status.HTTP_200_OK)
        self.assertEqual(zip_res["Content-Type"], "application/zip")
        self.assertIn(".zip", zip_res["Content-Disposition"])

        zip_bytes = b"".join(zip_res.streaming_content)
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            names = set(zf.namelist())
            self.assertIn("ProjectDocs/readme.txt", names)
            self.assertIn("ProjectDocs/Specs/design.txt", names)
            self.assertIn("ProjectDocs/EmptySub/", names)
            self.assertNotIn("ProjectDocs/deleted.txt", names)
            self.assertNotIn("ProjectDocs/OldTrashed/hidden.txt", names)
            self.assertEqual(zf.read("ProjectDocs/readme.txt"), b"hello world!")
            self.assertEqual(zf.read("ProjectDocs/Specs/design.txt"), b"spec notes!")

        # Subfolder ZIP download
        sub_zip_res = anon_client.get(
            f"/api/drive/share/public/{token_allowed}/download/?folder_id={sub_empty.id}"
        )
        self.assertEqual(sub_zip_res.status_code, status.HTTP_200_OK)
        with zipfile.ZipFile(
            io.BytesIO(b"".join(sub_zip_res.streaming_content)), "r"
        ) as zf:
            self.assertEqual(zf.namelist(), ["EmptySub/"])

        # View-only shared folder blocks both ZIP download and individual file download
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{token_no_dl}/download/"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{token_no_dl}/download/?file_id={f_root.id}"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

    @patch("drive.services.generate_download_url", return_value="https://s3.local/dl")
    def test_owner_share_links_tracking_update_revoke_and_delete(self, _mock_dl_url):
        from datetime import timedelta

        active_file = self._create_sample_file(name="active.pdf")
        expired_file = self._create_sample_file(name="expired.pdf")
        revoked_file = self._create_sample_file(name="revoked.pdf")
        trashed_file = self._create_sample_file(name="trashed.pdf")

        active_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(active_file.id), "allow_download": True},
            format="json",
        )
        expired_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(expired_file.id), "expires_in": 3600},
            format="json",
        )
        revoked_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(revoked_file.id)},
            format="json",
        )
        trashed_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(trashed_file.id)},
            format="json",
        )

        # Force states for expired, revoked, and trashed links
        ShareLink.objects.filter(pk=expired_res.data["link"]["id"]).update(
            expires_at=timezone.now() - timedelta(minutes=5)
        )
        ShareLink.objects.filter(pk=revoked_res.data["link"]["id"]).update(
            revoked_at=timezone.now()
        )
        trashed_file.is_trashed = True
        trashed_file.save(update_fields=["is_trashed"])

        # Default GET returns only active links
        active_only = self.client.get("/api/drive/share/public/")
        self.assertEqual(active_only.status_code, status.HTTP_200_OK)
        self.assertEqual(len(active_only.data["links"]), 1)
        self.assertEqual(active_only.data["links"][0]["status"], "active")

        # include_inactive=1 returns all 4 links with accurate statuses & item metadata
        all_res = self.client.get("/api/drive/share/public/?include_inactive=1")
        self.assertEqual(all_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(all_res.data["links"]), 4)
        by_name = {item["item_name"]: item for item in all_res.data["links"]}
        self.assertEqual(by_name["active.pdf"]["status"], "active")
        self.assertEqual(by_name["active.pdf"]["item_mime_type"], "application/pdf")
        self.assertEqual(by_name["active.pdf"]["item_size"], 2048)
        self.assertFalse(by_name["active.pdf"]["item_is_trashed"])
        self.assertEqual(by_name["expired.pdf"]["status"], "expired")
        self.assertEqual(by_name["revoked.pdf"]["status"], "revoked")
        self.assertEqual(by_name["trashed.pdf"]["status"], "trashed")
        self.assertTrue(by_name["trashed.pdf"]["item_is_trashed"])

        # Toggle allow_download via PATCH and verify immediate enforcement
        active_link_id = active_res.data["link"]["id"]
        active_token = active_res.data["token"]
        anon_client = APIClient()
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{active_token}/download/"
            ).status_code,
            status.HTTP_200_OK,
        )

        patch_res = self.client.patch(
            f"/api/drive/share/links/{active_link_id}/",
            {"allow_download": False},
            format="json",
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertFalse(patch_res.data["link"]["allow_download"])
        self.assertEqual(
            anon_client.get(
                f"/api/drive/share/public/{active_token}/download/"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Updating a revoked link is rejected with 400
        revoked_link_id = revoked_res.data["link"]["id"]
        self.assertEqual(
            self.client.patch(
                f"/api/drive/share/links/{revoked_link_id}/",
                {"allow_download": False},
                format="json",
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Owner isolation: Bob cannot update, revoke, or delete Alice's links
        bob_client = APIClient()
        bob_client.force_authenticate(user=self.other_user)
        self.assertEqual(
            bob_client.patch(
                f"/api/drive/share/links/{active_link_id}/",
                {"allow_download": True},
                format="json",
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            bob_client.post(
                f"/api/drive/share/links/{active_link_id}/revoke/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            bob_client.delete(
                f"/api/drive/share/links/{active_link_id}/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Revoke active link -> status revoked & public endpoint returns 404
        revoke_res = self.client.post(
            f"/api/drive/share/links/{active_link_id}/revoke/"
        )
        self.assertEqual(revoke_res.status_code, status.HTTP_200_OK)
        self.assertEqual(revoke_res.data["link"]["status"], "revoked")
        self.assertEqual(
            anon_client.get(f"/api/drive/share/public/{active_token}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Delete link removes it from database
        del_res = self.client.delete(f"/api/drive/share/links/{active_link_id}/")
        self.assertEqual(del_res.status_code, status.HTTP_200_OK)
        self.assertFalse(ShareLink.objects.filter(pk=active_link_id).exists())

    def test_cursor_pagination_folder_contents(self):
        root_res = self.client.get("/api/drive/folders/root/")
        root = Folder.objects.get(pk=root_res.data["folder"]["id"])

        for name in ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]:
            Folder.objects.create(owner=self.user, parent=root, name=name)
        for i in range(5):
            FileObject.objects.create(
                owner=self.user,
                folder=root,
                original_name=f"doc-{i}.txt",
                object_key=f"users/{self.user.pk}/files/doc-{i}.txt",
                mime_type="text/plain",
                size=100 + i,
                status=FileObject.Status.COMPLETED,
            )

        # Page 1: both collections limited to page_size=2
        p1 = self.client.get("/api/drive/folders/root/?page_size=2")
        self.assertEqual(p1.status_code, status.HTTP_200_OK)
        self.assertEqual(len(p1.data["folders"]), 2)
        self.assertEqual(len(p1.data["files"]), 2)
        self.assertTrue(p1.data["pagination"]["folders"]["has_more"])
        self.assertTrue(p1.data["pagination"]["files"]["has_more"])

        # Traverse remaining folders with target=folders
        seen_folders = [f["id"] for f in p1.data["folders"]]
        cursor = p1.data["pagination"]["folders"]["next_cursor"]
        while cursor:
            res = self.client.get(
                f"/api/drive/folders/root/?page_size=2&target=folders&folders_cursor={cursor}"
            )
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertEqual(res.data["files"], [])
            seen_folders.extend(f["id"] for f in res.data["folders"])
            meta = res.data["pagination"]["folders"]
            cursor = meta["next_cursor"] if meta["has_more"] else None
        self.assertEqual(len(seen_folders), 5)
        self.assertEqual(len(set(seen_folders)), 5)

        # Traverse remaining files with target=files
        seen_files = [f["id"] for f in p1.data["files"]]
        cursor = p1.data["pagination"]["files"]["next_cursor"]
        while cursor:
            res = self.client.get(
                f"/api/drive/folders/root/?page_size=2&target=files&files_cursor={cursor}"
            )
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertEqual(res.data["folders"], [])
            seen_files.extend(f["id"] for f in res.data["files"])
            meta = res.data["pagination"]["files"]
            cursor = meta["next_cursor"] if meta["has_more"] else None
        self.assertEqual(len(seen_files), 5)
        self.assertEqual(len(set(seen_files)), 5)

        # Invalid cursor returns 400
        bad = self.client.get("/api/drive/folders/root/?folders_cursor=not-a-cursor")
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)

    def test_cursor_pagination_starred_trash_and_folder_tree(self):
        root_res = self.client.get("/api/drive/folders/root/")
        root = Folder.objects.get(pk=root_res.data["folder"]["id"])

        # Starred: 4 folders + 4 files
        for name in ["S1", "S2", "S3", "S4"]:
            Folder.objects.create(
                owner=self.user, parent=root, name=name, is_starred=True
            )
        for i in range(4):
            FileObject.objects.create(
                owner=self.user,
                folder=root,
                original_name=f"star-{i}.txt",
                object_key=f"users/{self.user.pk}/files/star-{i}.txt",
                mime_type="text/plain",
                size=50,
                is_starred=True,
                status=FileObject.Status.COMPLETED,
            )

        sp1 = self.client.get("/api/drive/starred/?page_size=2")
        self.assertEqual(sp1.status_code, status.HTTP_200_OK)
        self.assertEqual(len(sp1.data["folders"]), 2)
        self.assertEqual(len(sp1.data["files"]), 2)
        sp2 = self.client.get(
            f"/api/drive/starred/?page_size=2&target=folders&folders_cursor={sp1.data['pagination']['folders']['next_cursor']}"
        )
        self.assertEqual(len(sp2.data["folders"]), 2)
        self.assertFalse(sp2.data["pagination"]["folders"]["has_more"])
        sf2 = self.client.get(
            f"/api/drive/starred/?page_size=2&target=files&files_cursor={sp1.data['pagination']['files']['next_cursor']}"
        )
        self.assertEqual(len(sf2.data["files"]), 2)
        self.assertFalse(sf2.data["pagination"]["files"]["has_more"])

        # Trash: include ties on trashed_at and trashed_at=None (nulls_last)
        now = timezone.now()
        t_null_f = Folder.objects.create(
            owner=self.user, parent=root, name="TNull", is_trashed=True, trashed_at=None
        )
        Folder.objects.create(
            owner=self.user, parent=root, name="TTie1", is_trashed=True, trashed_at=now
        )
        Folder.objects.create(
            owner=self.user, parent=root, name="TTie2", is_trashed=True, trashed_at=now
        )
        t_null_file = FileObject.objects.create(
            owner=self.user,
            folder=root,
            original_name="tnull.txt",
            object_key=f"users/{self.user.pk}/files/tnull.txt",
            mime_type="text/plain",
            size=10,
            is_trashed=True,
            trashed_at=None,
            status=FileObject.Status.COMPLETED,
        )
        FileObject.objects.create(
            owner=self.user,
            folder=root,
            original_name="ttie1.txt",
            object_key=f"users/{self.user.pk}/files/ttie1.txt",
            mime_type="text/plain",
            size=10,
            is_trashed=True,
            trashed_at=now,
            status=FileObject.Status.COMPLETED,
        )
        FileObject.objects.create(
            owner=self.user,
            folder=root,
            original_name="ttie2.txt",
            object_key=f"users/{self.user.pk}/files/ttie2.txt",
            mime_type="text/plain",
            size=10,
            is_trashed=True,
            trashed_at=now,
            status=FileObject.Status.COMPLETED,
        )

        # Traverse all trashed folders page_size=1
        trash_folder_ids = []
        cursor = None
        while True:
            url = "/api/drive/trash/?page_size=1&target=folders" + (
                f"&folders_cursor={cursor}" if cursor else ""
            )
            tr = self.client.get(url)
            self.assertEqual(tr.status_code, status.HTTP_200_OK)
            trash_folder_ids.extend(f["id"] for f in tr.data["folders"])
            meta = tr.data["pagination"]["folders"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(len(trash_folder_ids), 3)
        self.assertEqual(len(set(trash_folder_ids)), 3)
        self.assertEqual(trash_folder_ids[-1], str(t_null_f.id))

        trash_file_ids = []
        cursor = None
        while True:
            url = "/api/drive/trash/?page_size=1&target=files" + (
                f"&files_cursor={cursor}" if cursor else ""
            )
            tr = self.client.get(url)
            self.assertEqual(tr.status_code, status.HTTP_200_OK)
            trash_file_ids.extend(f["id"] for f in tr.data["files"])
            meta = tr.data["pagination"]["files"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(len(trash_file_ids), 3)
        self.assertEqual(len(set(trash_file_ids)), 3)
        self.assertEqual(trash_file_ids[-1], str(t_null_file.id))

        # Folder tree: root first, alphabetical afterwards, exclude_folder_id respected
        excluded = Folder.objects.create(owner=self.user, parent=root, name="ExcludeMe")
        tree_ids = []
        tree_names = []
        cursor = None
        while True:
            url = f"/api/drive/folders/tree/?page_size=2&exclude_folder_id={excluded.id}" + (
                f"&cursor={cursor}" if cursor else ""
            )
            tr = self.client.get(url)
            self.assertEqual(tr.status_code, status.HTTP_200_OK)
            tree_ids.extend(f["id"] for f in tr.data["folders"])
            tree_names.extend(f["name"] for f in tr.data["folders"])
            meta = tr.data["pagination"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(tree_names[0], "My Drive")
        self.assertEqual(tree_names[1:], ["S1", "S2", "S3", "S4"])
        self.assertNotIn(str(excluded.id), tree_ids)

    def test_cursor_pagination_public_shared_folder_and_owner_share_links(self):
        from datetime import timedelta

        root_res = self.client.get("/api/drive/folders/root/")
        root = Folder.objects.get(pk=root_res.data["folder"]["id"])
        shared = Folder.objects.create(owner=self.user, parent=root, name="SharedRoot")

        for name in ["SubA", "SubB", "SubC"]:
            Folder.objects.create(owner=self.user, parent=shared, name=name)
        files = []
        for i in range(3):
            files.append(
                FileObject.objects.create(
                    owner=self.user,
                    folder=shared,
                    original_name=f"shared-{i}.txt",
                    object_key=f"users/{self.user.pk}/files/shared-{i}.txt",
                    mime_type="text/plain",
                    size=20 + i,
                    status=FileObject.Status.COMPLETED,
                )
            )

        token = self.client.post(
            "/api/drive/share/public/",
            {"folder_id": str(shared.id), "password": "pw1"},
            format="json",
        ).data["token"]

        anon = APIClient()
        unlock = anon.post(
            f"/api/drive/share/public/{token}/verify/?page_size=2",
            {"password": "pw1"},
            format="json",
        )
        self.assertEqual(unlock.status_code, status.HTTP_200_OK)
        self.assertEqual(len(unlock.data["folders"]), 2)
        self.assertEqual(len(unlock.data["files"]), 2)
        self.assertTrue(unlock.data["pagination"]["folders"]["has_more"])
        self.assertTrue(unlock.data["pagination"]["files"]["has_more"])

        headers = {"HTTP_X_SHARE_UNLOCK_TOKEN": unlock.data["unlock_token"]}
        next_folders = anon.get(
            f"/api/drive/share/public/{token}/?page_size=2&target=folders&folders_cursor={unlock.data['pagination']['folders']['next_cursor']}",
            **headers,
        )
        self.assertEqual(next_folders.status_code, status.HTTP_200_OK)
        self.assertEqual(len(next_folders.data["folders"]), 1)
        self.assertEqual(next_folders.data["files"], [])
        self.assertFalse(next_folders.data["pagination"]["folders"]["has_more"])

        next_files = anon.get(
            f"/api/drive/share/public/{token}/?page_size=2&target=files&files_cursor={unlock.data['pagination']['files']['next_cursor']}",
            **headers,
        )
        self.assertEqual(next_files.status_code, status.HTTP_200_OK)
        self.assertEqual(len(next_files.data["files"]), 1)
        self.assertEqual(next_files.data["folders"], [])
        self.assertFalse(next_files.data["pagination"]["files"]["has_more"])

        # Owner share links: create 3 more links (1 expired, 1 revoked, 1 active with different name)
        l_exp = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(files[0].id), "expires_in": 3600},
            format="json",
        ).data["link"]["id"]
        ShareLink.objects.filter(pk=l_exp).update(
            expires_at=timezone.now() - timedelta(minutes=1)
        )
        l_rev = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(files[1].id)},
            format="json",
        ).data["link"]["id"]
        ShareLink.objects.filter(pk=l_rev).update(revoked_at=timezone.now())
        self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(files[2].id)},
            format="json",
        )

        # Traverse all owner links with page_size=2
        seen_links = []
        cursor = None
        summary = None
        while True:
            url = "/api/drive/share/public/?include_inactive=1&page_size=2" + (
                f"&cursor={cursor}" if cursor else ""
            )
            res = self.client.get(url)
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            summary = res.data["summary"]
            seen_links.extend(item["id"] for item in res.data["links"])
            meta = res.data["pagination"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]

        self.assertEqual(len(seen_links), 4)
        self.assertEqual(len(set(seen_links)), 4)
        self.assertEqual(
            summary,
            {
                "all": 4,
                "active": 2,
                "expired": 1,
                "revoked": 1,
                "trashed": 0,
                "password_protected": 1,
            },
        )

        # Filter by status and q
        exp_only = self.client.get(
            "/api/drive/share/public/?include_inactive=1&status=expired"
        )
        self.assertEqual(exp_only.status_code, status.HTTP_200_OK)
        self.assertEqual(len(exp_only.data["links"]), 1)
        self.assertEqual(exp_only.data["links"][0]["status"], "expired")

        q_only = self.client.get(
            "/api/drive/share/public/?include_inactive=1&q=shared-2"
        )
        self.assertEqual(q_only.status_code, status.HTTP_200_OK)
        self.assertEqual(len(q_only.data["links"]), 1)
        self.assertEqual(q_only.data["links"][0]["item_name"], "shared-2.txt")


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    DRIVE_USER_QUOTA_BYTES=50 * 1024 * 1024,
    SHARE_LINK_ENCRYPTION_KEY=TEST_FERNET_KEY,
)
class UserToUserSharingTests(TestCase):
    def setUp(self):
        from django.core.cache import cache

        cache.clear()
        self.alice = User.objects.create_user(
            username="alice",
            email="alice@example.com",
            first_name="Alice",
            last_name="Smith",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.bob = User.objects.create_user(
            username="bob",
            email="bob@example.com",
            first_name="Bob",
            last_name="Jones",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.charlie = User.objects.create_user(
            username="charlie",
            email="charlie@example.com",
            first_name="Charlie",
            last_name="Brown",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.unverified = User.objects.create_user(
            username="unverified",
            email="unverified@example.com",
            first_name="Un",
            last_name="Verified",
            password="StrongPassword123!",
            is_verified=False,
        )
        self.alice_root = Folder.objects.create(
            owner=self.alice, name="My Drive", is_root=True
        )
        self.bob_root = Folder.objects.create(
            owner=self.bob, name="My Drive", is_root=True
        )
        self.alice_client = APIClient()
        self.alice_client.force_authenticate(user=self.alice)
        self.bob_client = APIClient()
        self.bob_client.force_authenticate(user=self.bob)
        self.charlie_client = APIClient()
        self.charlie_client.force_authenticate(user=self.charlie)

    def _create_file(
        self,
        owner=None,
        folder=None,
        name="notes.pdf",
        mime_type="application/pdf",
        size=1024 * 1024,
        key_suffix=None,
    ):
        owner = owner or self.alice
        folder = folder or self.alice_root
        suffix = key_suffix or name
        return FileObject.objects.create(
            owner=owner,
            folder=folder,
            original_name=name,
            object_key=f"users/{owner.pk}/files/{suffix}",
            mime_type=mime_type,
            size=size,
            status=FileObject.Status.COMPLETED,
        )

    def test_share_file_and_folder_multiple_users_no_password_required(self):
        from drive.models import UserShare

        f = self._create_file(name="design.pdf", size=2 * 1024 * 1024)
        folder = Folder.objects.create(
            owner=self.alice, parent=self.alice_root, name="Projects"
        )

        # Password rejected for user-to-user sharing
        pw_res = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "file_id": str(f.id),
                "recipient_ids": [self.bob.id],
                "password": "should-not-be-allowed",
            },
            format="json",
        )
        self.assertEqual(pw_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Share file with Bob and Charlie simultaneously (no password)
        res = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "file_id": str(f.id),
                "recipient_ids": [self.bob.id, self.charlie.id],
                "permission": "download",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(len(res.data["shares"]), 2)
        self.assertEqual(UserShare.objects.filter(shared_file=f).count(), 2)

        # Share folder by username & email mix
        folder_res = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "folder_id": str(folder.id),
                "recipients": ["bob", "CHARLIE@EXAMPLE.COM"],
                "permission": "view",
            },
            format="json",
        )
        self.assertEqual(folder_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(len(folder_res.data["shares"]), 2)

        # Original ownership and object_key remain untouched
        f.refresh_from_db()
        folder.refresh_from_db()
        self.assertEqual(f.owner_id, self.alice.id)
        self.assertEqual(folder.owner_id, self.alice.id)
        self.assertEqual(FileObject.objects.filter(owner=self.bob).count(), 0)
        self.assertEqual(Folder.objects.filter(owner=self.bob, is_root=False).count(), 0)

    def test_duplicate_prevention_db_constraints_and_reshare_after_revoke(self):
        from datetime import timedelta
        from django.db import IntegrityError, transaction
        from drive.models import UserShare

        f = self._create_file(name="contract.pdf")
        folder = Folder.objects.create(
            owner=self.alice, parent=self.alice_root, name="Legal"
        )

        # Self-share rejected via API
        self.assertEqual(
            self.alice_client.post(
                "/api/drive/share/users/",
                {"file_id": str(f.id), "recipient_ids": [self.alice.id]},
                format="json",
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Root folder share rejected via API
        self.assertEqual(
            self.alice_client.post(
                "/api/drive/share/users/",
                {"folder_id": str(self.alice_root.id), "recipient_ids": [self.bob.id]},
                format="json",
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # Unverified user rejected
        self.assertEqual(
            self.alice_client.post(
                "/api/drive/share/users/",
                {"file_id": str(f.id), "recipient_ids": [self.unverified.id]},
                format="json",
            ).status_code,
            status.HTTP_400_BAD_REQUEST,
        )

        # First share succeeds
        create_res = self.alice_client.post(
            "/api/drive/share/users/",
            {"file_id": str(f.id), "recipient_ids": [self.bob.id]},
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        share_id = create_res.data["shares"][0]["id"]

        # Duplicate active share rejected by API
        dup_res = self.alice_client.post(
            "/api/drive/share/users/",
            {"file_id": str(f.id), "recipient_ids": [self.bob.id]},
            format="json",
        )
        self.assertEqual(dup_res.status_code, status.HTTP_400_BAD_REQUEST)

        # DB-level partial unique constraint blocks raw duplicate active share
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                UserShare.objects.bulk_create(
                    [
                        UserShare(
                            owner=self.alice,
                            recipient=self.bob,
                            shared_file=f,
                            permission=UserShare.Permission.VIEW,
                        )
                    ]
                )

        # DB-level CheckConstraint blocks both file and folder set
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                UserShare.objects.bulk_create(
                    [
                        UserShare(
                            owner=self.alice,
                            recipient=self.charlie,
                            shared_file=f,
                            shared_folder=folder,
                            permission=UserShare.Permission.VIEW,
                        )
                    ]
                )

        # DB-level CheckConstraint blocks neither file nor folder set
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                UserShare.objects.bulk_create(
                    [
                        UserShare(
                            owner=self.alice,
                            recipient=self.charlie,
                            permission=UserShare.Permission.VIEW,
                        )
                    ]
                )

        # DB-level CheckConstraint blocks self-share
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                UserShare.objects.bulk_create(
                    [
                        UserShare(
                            owner=self.alice,
                            recipient=self.alice,
                            shared_file=f,
                            permission=UserShare.Permission.VIEW,
                        )
                    ]
                )

        # Re-sharing succeeds after revocation
        self.assertEqual(
            self.alice_client.post(
                f"/api/drive/share/users/{share_id}/revoke/"
            ).status_code,
            status.HTTP_200_OK,
        )
        reshare_res = self.alice_client.post(
            "/api/drive/share/users/",
            {"file_id": str(f.id), "recipient_ids": [self.bob.id]},
            format="json",
        )
        self.assertEqual(reshare_res.status_code, status.HTTP_201_CREATED)
        new_share_id = reshare_res.data["shares"][0]["id"]

        # Re-sharing succeeds after expiration (old expired row auto-revoked)
        UserShare.objects.filter(pk=new_share_id).update(
            expires_at=timezone.now() - timedelta(minutes=5)
        )
        after_expiry_res = self.alice_client.post(
            "/api/drive/share/users/",
            {"file_id": str(f.id), "recipient_ids": [self.bob.id]},
            format="json",
        )
        self.assertEqual(after_expiry_res.status_code, status.HTTP_201_CREATED)

    def test_unauthorized_sharing_idor_and_recipient_restrictions(self):
        f = self._create_file(name="secret.pdf")
        folder = Folder.objects.create(
            owner=self.alice, parent=self.alice_root, name="SecretDir"
        )

        # Bob cannot share Alice's file or folder
        self.assertEqual(
            self.bob_client.post(
                "/api/drive/share/users/",
                {"file_id": str(f.id), "recipient_ids": [self.charlie.id]},
                format="json",
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.post(
                "/api/drive/share/users/",
                {"folder_id": str(folder.id), "recipient_ids": [self.charlie.id]},
                format="json",
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Alice shares file with Bob
        share_id = self.alice_client.post(
            "/api/drive/share/users/",
            {"file_id": str(f.id), "recipient_ids": [self.bob.id]},
            format="json",
        ).data["shares"][0]["id"]

        # Bob (recipient) cannot re-share, modify, trash, delete, list access, update, or revoke
        self.assertEqual(
            self.bob_client.post(
                "/api/drive/share/users/",
                {"file_id": str(f.id), "recipient_ids": [self.charlie.id]},
                format="json",
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/access/?file_id={f.id}"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.patch(
                f"/api/drive/files/{f.id}/", {"name": "hacked.pdf"}, format="json"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.post(f"/api/drive/files/{f.id}/trash/").status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.delete(f"/api/drive/files/{f.id}/").status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.patch(
                f"/api/drive/share/users/{share_id}/",
                {"permission": "view"},
                format="json",
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.post(
                f"/api/drive/share/users/{share_id}/revoke/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.delete(
                f"/api/drive/share/users/{share_id}/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Charlie (third party) cannot access Bob's share ID
        self.assertEqual(
            self.charlie_client.get(
                f"/api/drive/share/users/{share_id}/item/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.charlie_client.get(
                f"/api/drive/share/users/{share_id}/preview/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.charlie_client.get(
                f"/api/drive/share/users/{share_id}/download/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

    @patch("drive.services.generate_download_url", return_value="https://s3.local/shared")
    @patch("drive.services.get_object_body")
    def test_recipient_nested_folder_permissions_revocation_and_trash(
        self, mock_get_body, _mock_dl_url
    ):
        parent_private = Folder.objects.create(
            owner=self.alice, parent=self.alice_root, name="PrivateParent"
        )
        sibling_private = Folder.objects.create(
            owner=self.alice, parent=parent_private, name="SiblingSecret"
        )
        shared_folder = Folder.objects.create(
            owner=self.alice, parent=parent_private, name="TeamDocs"
        )
        sub_folder = Folder.objects.create(
            owner=self.alice, parent=shared_folder, name="Specs"
        )
        trashed_sub = Folder.objects.create(
            owner=self.alice,
            parent=shared_folder,
            name="OldSub",
            is_trashed=True,
        )
        txt_file = self._create_file(
            folder=sub_folder,
            name="spec.txt",
            mime_type="text/plain",
            size=11,
            key_suffix="spec.txt",
        )
        bin_file = self._create_file(
            folder=shared_folder,
            name="app.bin",
            mime_type="application/octet-stream",
            size=64,
            key_suffix="app.bin",
        )
        outside_file = self._create_file(
            folder=sibling_private,
            name="secret.txt",
            mime_type="text/plain",
            size=6,
            key_suffix="secret.txt",
        )
        mock_get_body.side_effect = lambda key: io.BytesIO(b"hello world")

        # Share with download permission
        share_id = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "folder_id": str(shared_folder.id),
                "recipient_ids": [self.bob.id],
                "permission": "download",
            },
            format="json",
        ).data["shares"][0]["id"]

        # Bob sees it in Shared with me
        with_me = self.bob_client.get("/api/drive/share/users/with-me/")
        self.assertEqual(with_me.status_code, status.HTTP_200_OK)
        self.assertEqual(len(with_me.data["shares"]), 1)
        self.assertEqual(with_me.data["shares"][0]["owner"]["username"], "alice")
        self.assertEqual(with_me.data["shares"][0]["item_name"], "TeamDocs")

        # Bob browses nested subfolder with scoped breadcrumbs
        sub_res = self.bob_client.get(
            f"/api/drive/share/users/{share_id}/item/?folder_id={sub_folder.id}"
        )
        self.assertEqual(sub_res.status_code, status.HTTP_200_OK)
        self.assertEqual(
            [c["name"] for c in sub_res.data["breadcrumbs"]],
            ["TeamDocs", "Specs"],
        )
        self.assertEqual([f["name"] for f in sub_res.data["files"]], ["spec.txt"])

        # Cannot escape to parent, sibling, trashed subfolder, or outside file
        for bad_folder_id in (parent_private.id, sibling_private.id, trashed_sub.id):
            self.assertEqual(
                self.bob_client.get(
                    f"/api/drive/share/users/{share_id}/item/?folder_id={bad_folder_id}"
                ).status_code,
                status.HTTP_404_NOT_FOUND,
            )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/download/?file_id={outside_file.id}"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Download permission allows ZIP and file downloads
        zip_res = self.bob_client.get(
            f"/api/drive/share/users/{share_id}/download/"
        )
        self.assertEqual(zip_res.status_code, status.HTTP_200_OK)
        self.assertEqual(zip_res["Content-Type"], "application/zip")
        zip_bytes = b"".join(zip_res.streaming_content)
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            self.assertIn("TeamDocs/Specs/spec.txt", zf.namelist())
            self.assertIn("TeamDocs/app.bin", zf.namelist())

        # Downgrade to view-only -> previewable txt ok, binary preview & downloads blocked
        self.assertEqual(
            self.alice_client.patch(
                f"/api/drive/share/users/{share_id}/",
                {"permission": "view"},
                format="json",
            ).status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/preview/?file_id={txt_file.id}"
            ).status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/preview/?file_id={bin_file.id}"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/download/?file_id={txt_file.id}"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/download/"
            ).status_code,
            status.HTTP_403_FORBIDDEN,
        )

        # Trashing an ancestor invalidates recipient access immediately
        parent_private.is_trashed = True
        parent_private.save(update_fields=["is_trashed"])
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/item/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        parent_private.is_trashed = False
        parent_private.save(update_fields=["is_trashed"])

        # Revoking invalidates access immediately and removes from Shared with me
        self.assertEqual(
            self.alice_client.post(
                f"/api/drive/share/users/{share_id}/revoke/"
            ).status_code,
            status.HTTP_200_OK,
        )
        self.assertEqual(
            self.bob_client.get("/api/drive/share/users/with-me/").data["shares"], []
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/item/?folder_id={sub_folder.id}"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/preview/?file_id={txt_file.id}"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

    def test_bulk_revoke_and_storage_quota_invariance(self):
        big_file = self._create_file(name="movie.mp4", size=10 * 1024 * 1024)
        second_file = self._create_file(name="doc.pdf", size=3 * 1024 * 1024)

        alice_before = self.alice_client.get("/api/drive/quota/").data
        bob_before = self.bob_client.get("/api/drive/quota/").data
        self.assertEqual(alice_before["used_bytes"], 13 * 1024 * 1024)
        self.assertEqual(bob_before["used_bytes"], 0)

        s1 = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "file_id": str(big_file.id),
                "recipient_ids": [self.bob.id, self.charlie.id],
            },
            format="json",
        ).data["shares"]
        s2 = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "file_id": str(second_file.id),
                "recipient_ids": [self.bob.id],
            },
            format="json",
        ).data["shares"]

        # Quota unchanged for both owner and recipient while shared
        self.assertEqual(
            self.alice_client.get("/api/drive/quota/").data["used_bytes"],
            alice_before["used_bytes"],
        )
        self.assertEqual(
            self.bob_client.get("/api/drive/quota/").data["used_bytes"],
            bob_before["used_bytes"],
        )

        # Bob cannot bulk revoke Alice's shares
        self.assertEqual(
            self.bob_client.post(
                "/api/drive/share/users/bulk-revoke/",
                {"share_ids": [s1[0]["id"]]},
                format="json",
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        # Bulk revoke by file_id
        bulk_file_res = self.alice_client.post(
            "/api/drive/share/users/bulk-revoke/",
            {"file_id": str(big_file.id)},
            format="json",
        )
        self.assertEqual(bulk_file_res.status_code, status.HTTP_200_OK)
        self.assertEqual(bulk_file_res.data["revoked_count"], 2)

        # Bulk revoke by share_ids
        bulk_ids_res = self.alice_client.post(
            "/api/drive/share/users/bulk-revoke/",
            {"share_ids": [s2[0]["id"]]},
            format="json",
        )
        self.assertEqual(bulk_ids_res.status_code, status.HTTP_200_OK)
        self.assertEqual(bulk_ids_res.data["revoked_count"], 1)

        # Quota still completely unchanged after revocation
        self.assertEqual(
            self.alice_client.get("/api/drive/quota/").data["used_bytes"],
            alice_before["used_bytes"],
        )
        self.assertEqual(
            self.bob_client.get("/api/drive/quota/").data["used_bytes"],
            bob_before["used_bytes"],
        )

    def test_expired_shares_hidden_from_recipient_and_shown_in_shared_by_me(self):
        from datetime import timedelta
        from drive.models import UserShare

        f = self._create_file(name="temp.pdf")
        res = self.alice_client.post(
            "/api/drive/share/users/",
            {
                "file_id": str(f.id),
                "recipient_ids": [self.bob.id],
                "expires_in": 3600,
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        share_id = res.data["shares"][0]["id"]

        # Force expiration
        UserShare.objects.filter(pk=share_id).update(
            expires_at=timezone.now() - timedelta(minutes=1)
        )

        self.assertEqual(
            self.bob_client.get("/api/drive/share/users/with-me/").data["shares"], []
        )
        self.assertEqual(
            self.bob_client.get(
                f"/api/drive/share/users/{share_id}/item/"
            ).status_code,
            status.HTTP_404_NOT_FOUND,
        )

        by_me = self.alice_client.get("/api/drive/share/users/by-me/?status=expired")
        self.assertEqual(by_me.status_code, status.HTTP_200_OK)
        self.assertEqual(len(by_me.data["shares"]), 1)
        self.assertEqual(by_me.data["shares"][0]["status"], "expired")
        self.assertEqual(by_me.data["summary"]["expired"], 1)

    def test_cursor_pagination_and_n_plus_one_prevention(self):
        # Create 5 extra verified users for user search pagination
        extra_users = [
            User.objects.create_user(
                username=f"peer{i}",
                email=f"peer{i}@example.com",
                first_name="Peer",
                last_name=f"User{i}",
                password="StrongPassword123!",
                is_verified=True,
            )
            for i in range(5)
        ]

        # User search cursor pagination (page_size=2)
        seen_users = []
        cursor = None
        while True:
            url = "/api/drive/share/users/search/?q=peer&page_size=2" + (
                f"&cursor={cursor}" if cursor else ""
            )
            res = self.alice_client.get(url)
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            seen_users.extend(u["username"] for u in res.data["users"])
            # Ensure sensitive fields are omitted
            for u in res.data["users"]:
                for secret_field in ("password", "dob", "gender", "last_login", "is_verified"):
                    self.assertNotIn(secret_field, u)
            meta = res.data["pagination"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(seen_users, ["peer0", "peer1", "peer2", "peer3", "peer4"])

        # Create 5 files shared with Bob and assert pagination + bounded query count
        files = [
            self._create_file(name=f"item-{i}.pdf", key_suffix=f"item-{i}.pdf")
            for i in range(5)
        ]
        for f in files:
            self.alice_client.post(
                "/api/drive/share/users/",
                {"file_id": str(f.id), "recipient_ids": [self.bob.id]},
                format="json",
            )
        # Share first file with all extra users for access list pagination
        self.alice_client.post(
            "/api/drive/share/users/",
            {
                "file_id": str(files[0].id),
                "recipient_ids": [u.id for u in extra_users],
            },
            format="json",
        )

        # Traverse Shared with me (page_size=2)
        seen_with_me = []
        cursor = None
        while True:
            url = "/api/drive/share/users/with-me/?page_size=2" + (
                f"&cursor={cursor}" if cursor else ""
            )
            res = self.bob_client.get(url)
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            seen_with_me.extend(s["id"] for s in res.data["shares"])
            meta = res.data["pagination"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(len(seen_with_me), 5)
        self.assertEqual(len(set(seen_with_me)), 5)

        # Traverse Shared by me (page_size=3)
        seen_by_me = []
        cursor = None
        while True:
            url = "/api/drive/share/users/by-me/?page_size=3" + (
                f"&cursor={cursor}" if cursor else ""
            )
            res = self.alice_client.get(url)
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            seen_by_me.extend(s["id"] for s in res.data["shares"])
            meta = res.data["pagination"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(len(seen_by_me), 10)
        self.assertEqual(len(set(seen_by_me)), 10)

        # Traverse Resource access list (page_size=2)
        seen_access = []
        cursor = None
        while True:
            url = f"/api/drive/share/users/access/?file_id={files[0].id}&page_size=2" + (
                f"&cursor={cursor}" if cursor else ""
            )
            res = self.alice_client.get(url)
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            seen_access.extend(s["id"] for s in res.data["shares"])
            meta = res.data["pagination"]
            if not meta["has_more"]:
                break
            cursor = meta["next_cursor"]
        self.assertEqual(len(seen_access), 6)
        self.assertEqual(len(set(seen_access)), 6)

        # Bounded query counts (no N+1)
        with self.assertNumQueries(1):
            res = self.bob_client.get("/api/drive/share/users/with-me/?page_size=20")
            self.assertEqual(len(res.data["shares"]), 5)

        with self.assertNumQueries(2):
            res = self.alice_client.get("/api/drive/share/users/by-me/?page_size=20")
            self.assertEqual(len(res.data["shares"]), 10)

        with self.assertNumQueries(2):
            res = self.alice_client.get(
                f"/api/drive/share/users/access/?file_id={files[0].id}&page_size=20"
            )
            self.assertEqual(len(res.data["shares"]), 6)

    def test_rate_limiting_on_sharing_endpoints(self):
        from django.core.cache import cache
        from drive.throttles import (
            BulkShareThrottle,
            ShareCreateThrottle,
            ShareRevokeThrottle,
            ShareUpdateThrottle,
            UserSearchThrottle,
        )

        f1 = self._create_file(name="r1.pdf", key_suffix="r1.pdf")
        f2 = self._create_file(name="r2.pdf", key_suffix="r2.pdf")
        share_id = self.alice_client.post(
            "/api/drive/share/users/",
            {"file_id": str(f1.id), "recipient_ids": [self.bob.id]},
            format="json",
        ).data["shares"][0]["id"]

        # 1. User search throttle
        cache.clear()
        with patch.dict(UserSearchThrottle.THROTTLE_RATES, {"share_user_search": "2/min"}):
            self.assertEqual(
                self.alice_client.get("/api/drive/share/users/search/?q=bo").status_code,
                status.HTTP_200_OK,
            )
            self.assertEqual(
                self.alice_client.get("/api/drive/share/users/search/?q=bo").status_code,
                status.HTTP_200_OK,
            )
            self.assertEqual(
                self.alice_client.get("/api/drive/share/users/search/?q=bo").status_code,
                status.HTTP_429_TOO_MANY_REQUESTS,
            )

        # 2. Bulk share throttle
        cache.clear()
        with patch.dict(BulkShareThrottle.THROTTLE_RATES, {"share_bulk": "1/min"}):
            self.assertEqual(
                self.alice_client.post(
                    "/api/drive/share/users/",
                    {
                        "file_id": str(f2.id),
                        "recipient_ids": [self.bob.id, self.charlie.id],
                    },
                    format="json",
                ).status_code,
                status.HTTP_201_CREATED,
            )
            self.assertEqual(
                self.alice_client.post(
                    "/api/drive/share/users/",
                    {
                        "file_id": str(f2.id),
                        "recipient_ids": [self.bob.id, self.charlie.id],
                    },
                    format="json",
                ).status_code,
                status.HTTP_429_TOO_MANY_REQUESTS,
            )

        # 3. Single share create throttle
        cache.clear()
        with patch.dict(ShareCreateThrottle.THROTTLE_RATES, {"share_create": "1/min"}):
            self.alice_client.post(
                "/api/drive/share/users/",
                {"file_id": str(f1.id), "recipient_ids": [self.charlie.id]},
                format="json",
            )
            self.assertEqual(
                self.alice_client.post(
                    "/api/drive/share/users/",
                    {"file_id": str(f1.id), "recipient_ids": [self.charlie.id]},
                    format="json",
                ).status_code,
                status.HTTP_429_TOO_MANY_REQUESTS,
            )

        # 4. Permission update throttle
        cache.clear()
        with patch.dict(ShareUpdateThrottle.THROTTLE_RATES, {"share_update": "1/min"}):
            self.assertEqual(
                self.alice_client.patch(
                    f"/api/drive/share/users/{share_id}/",
                    {"permission": "view"},
                    format="json",
                ).status_code,
                status.HTTP_200_OK,
            )
            self.assertEqual(
                self.alice_client.patch(
                    f"/api/drive/share/users/{share_id}/",
                    {"permission": "download"},
                    format="json",
                ).status_code,
                status.HTTP_429_TOO_MANY_REQUESTS,
            )

        # 5. Revoke throttle
        cache.clear()
        with patch.dict(ShareRevokeThrottle.THROTTLE_RATES, {"share_revoke": "1/min"}):
            self.assertEqual(
                self.alice_client.post(
                    f"/api/drive/share/users/{share_id}/revoke/"
                ).status_code,
                status.HTTP_200_OK,
            )
            self.assertEqual(
                self.alice_client.post(
                    f"/api/drive/share/users/{share_id}/revoke/"
                ).status_code,
                status.HTTP_429_TOO_MANY_REQUESTS,
            )


from django.test import TransactionTestCase


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    DRIVE_USER_QUOTA_BYTES=50 * 1024 * 1024,
    SHARE_LINK_ENCRYPTION_KEY=TEST_FERNET_KEY,
)
class UserToUserSharingConcurrencyTests(TransactionTestCase):
    def test_concurrent_share_creation_creates_single_active_share(self):
        from concurrent.futures import ThreadPoolExecutor
        from django.db import connections
        from rest_framework.exceptions import ValidationError as DrfValidationError
        from drive.models import UserShare
        from drive.services import DriveUserShareService

        alice = User.objects.create_user(
            username="conc_alice",
            email="conc_alice@example.com",
            first_name="Alice",
            last_name="Concurrent",
            password="StrongPassword123!",
            is_verified=True,
        )
        bob = User.objects.create_user(
            username="conc_bob",
            email="conc_bob@example.com",
            first_name="Bob",
            last_name="Concurrent",
            password="StrongPassword123!",
            is_verified=True,
        )
        root = Folder.objects.create(owner=alice, name="My Drive", is_root=True)
        shared_file = FileObject.objects.create(
            owner=alice,
            folder=root,
            original_name="race.pdf",
            object_key=f"users/{alice.pk}/files/race.pdf",
            mime_type="application/pdf",
            size=1024,
            status=FileObject.Status.COMPLETED,
        )

        def attempt_share(_):
            try:
                DriveUserShareService.create_shares(
                    alice,
                    shared_file_id=shared_file.id,
                    recipient_ids=[bob.id],
                )
                return "created"
            except DrfValidationError:
                return "duplicate"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=4) as executor:
            outcomes = list(executor.map(attempt_share, range(4)))

        self.assertEqual(outcomes.count("created"), 1)
        self.assertEqual(outcomes.count("duplicate"), 3)
        self.assertEqual(
            UserShare.objects.filter(
                shared_file=shared_file,
                recipient=bob,
                revoked_at__isnull=True,
            ).count(),
            1,
        )


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    DRIVE_USER_QUOTA_BYTES=20 * 1024 * 1024,  # 20 MiB
    DRIVE_MULTIPART_THRESHOLD_BYTES=10 * 1024 * 1024,
    DRIVE_DEFAULT_PART_SIZE_BYTES=5 * 1024 * 1024,
    SHARE_LINK_ENCRYPTION_KEY=TEST_FERNET_KEY,
)
class DriveSecurityAndReliabilityRegressionTests(TestCase):
    def setUp(self):
        from django.core.cache import cache

        cache.clear()
        self.alice = User.objects.create_user(
            username="reg_alice",
            email="reg_alice@example.com",
            first_name="Alice",
            last_name="Reg",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.bob = User.objects.create_user(
            username="reg_bob",
            email="reg_bob@example.com",
            first_name="Bob",
            last_name="Reg",
            password="StrongPassword123!",
            is_verified=True,
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.alice)
        self.root = Folder.objects.create(
            owner=self.alice, name="My Drive", is_root=True
        )

    def _make_file(self, folder=None, name="doc.txt", size=1024, status_val=None):
        return FileObject.objects.create(
            owner=self.alice,
            folder=folder or self.root,
            original_name=name,
            object_key=f"users/{self.alice.pk}/files/{name}-{FileObject.objects.count()}",
            mime_type="text/plain",
            size=size,
            status=status_val or FileObject.Status.COMPLETED,
        )

    def test_public_share_rejects_root_folder_and_trashed_ancestor(self):
        # Root My Drive cannot be publicly shared
        root_res = self.client.post(
            "/api/drive/share/public/",
            {"folder_id": str(self.root.id)},
            format="json",
        )
        self.assertEqual(root_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Trashed ancestor blocks creating public share on child
        parent = Folder.objects.create(
            owner=self.alice, parent=self.root, name="Old", is_trashed=True, trashed_at=timezone.now()
        )
        child = Folder.objects.create(
            owner=self.alice, parent=parent, name="Inner", is_trashed=False
        )
        child_res = self.client.post(
            "/api/drive/share/public/",
            {"folder_id": str(child.id)},
            format="json",
        )
        self.assertEqual(child_res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_public_share_password_change_invalidates_old_unlock_token_and_ignores_query_param(self):
        f = self._make_file(name="secret.txt")
        create_res = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(f.id), "password": "OldPassword!1"},
            format="json",
        )
        self.assertEqual(create_res.status_code, status.HTTP_201_CREATED)
        token = create_res.data["token"]
        link_id = create_res.data["link"]["id"]

        anon = APIClient()
        verify_res = anon.post(
            f"/api/drive/share/public/{token}/verify/",
            {"password": "OldPassword!1"},
            format="json",
        )
        self.assertEqual(verify_res.status_code, status.HTTP_200_OK)
        unlock_token = verify_res.data["unlock_token"]

        # Header works
        ok_hdr = anon.get(
            f"/api/drive/share/public/{token}/",
            HTTP_X_SHARE_UNLOCK_TOKEN=unlock_token,
        )
        self.assertTrue(ok_hdr.data["unlocked"])

        # Query string unlock_token is ignored
        qs_ignored = anon.get(
            f"/api/drive/share/public/{token}/?unlock_token={unlock_token}"
        )
        self.assertFalse(qs_ignored.data["unlocked"])

        # Change link password -> old unlock token MUST be immediately invalid
        upd = self.client.patch(
            f"/api/drive/share/links/{link_id}/",
            {"password": "NewPassword!2"},
            format="json",
        )
        self.assertEqual(upd.status_code, status.HTTP_200_OK)

        after_pw_change = anon.get(
            f"/api/drive/share/public/{token}/",
            HTTP_X_SHARE_UNLOCK_TOKEN=unlock_token,
        )
        self.assertFalse(after_pw_change.data["unlocked"])

    def test_public_share_verify_bruteforce_throttling(self):
        from django.core.cache import cache
        from drive.throttles import PublicShareVerifyTokenThrottle

        f = self._make_file(name="brute.txt")
        token = self.client.post(
            "/api/drive/share/public/",
            {"file_id": str(f.id), "password": "CorrectPassword!"},
            format="json",
        ).data["token"]

        anon = APIClient()
        cache.clear()
        with patch.dict(
            PublicShareVerifyTokenThrottle.THROTTLE_RATES,
            {"public_share_verify_token": "2/min"},
        ):
            r1 = anon.post(
                f"/api/drive/share/public/{token}/verify/",
                {"password": "wrong1"},
                format="json",
            )
            r2 = anon.post(
                f"/api/drive/share/public/{token}/verify/",
                {"password": "wrong2"},
                format="json",
            )
            r3 = anon.post(
                f"/api/drive/share/public/{token}/verify/",
                {"password": "wrong3"},
                format="json",
            )
            self.assertEqual(r1.status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(r2.status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(r3.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    @patch("drive.tasks.dispatch_pending_cleanups")
    @patch("drive.services.ensure_bucket_ready")
    @patch("drive.services.generate_upload_url", return_value="https://s3.local/put")
    @patch("drive.services.get_object_metadata", return_value={"ContentLength": 15 * 1024 * 1024})
    def test_complete_upload_quota_exceeded_persists_aborted_and_cleanup_outbox(
        self, _mock_head, mock_put_url, _mock_bucket, mock_dispatch
    ):
        """Regression test: quota rejection must NOT roll back ABORTED status or cleanup outbox."""
        from drive.models import PendingStorageCleanup
        from drive.services import get_storage_usage

        # Already using 10 MiB
        self._make_file(name="existing.bin", size=10 * 1024 * 1024)

        # Initiate 8 MiB upload (fits under 20 MiB quota)
        init_res = self.client.post(
            "/api/drive/uploads/initiate/",
            {
                "folder_id": "root",
                "filename": "sneaky.bin",
                "size": 8 * 1024 * 1024,
                "mime_type": "application/octet-stream",
            },
            format="json",
        )
        self.assertEqual(init_res.status_code, status.HTTP_201_CREATED)
        mock_put_url.assert_called_once()
        self.assertEqual(
            mock_put_url.call_args.kwargs.get("content_length"),
            8 * 1024 * 1024,
        )

        # available_bytes MUST subtract pending_bytes (20 - 10 - 8 = 2 MiB)
        usage = get_storage_usage(self.alice)
        self.assertEqual(usage["available_bytes"], 2 * 1024 * 1024)

        file_id = init_res.data["file_id"]
        # Actual uploaded object in storage is 15 MiB -> exceeds 20 MiB quota
        with self.captureOnCommitCallbacks(execute=True):
            comp = self.client.post(
                f"/api/drive/uploads/{file_id}/complete/", {}, format="json"
            )
        self.assertEqual(comp.status_code, status.HTTP_400_BAD_REQUEST)

        # Status ABORTED and PendingStorageCleanup MUST persist (not rolled back!)
        fobj = FileObject.objects.get(pk=file_id)
        self.assertEqual(fobj.status, FileObject.Status.ABORTED)
        self.assertTrue(
            PendingStorageCleanup.objects.filter(
                object_key=fobj.object_key,
                action=PendingStorageCleanup.Action.DELETE_OBJECT,
                status=PendingStorageCleanup.Status.PENDING,
            ).exists()
        )
        mock_dispatch.assert_called_once()

    @patch("drive.services.ensure_bucket_ready")
    @patch("drive.services.create_multipart_upload", return_value="mp-val-1")
    @patch(
        "drive.services.list_uploaded_parts",
        return_value=[
            {"PartNumber": 1, "ETag": '"etag1"', "Size": 5 * 1024 * 1024},
            {"PartNumber": 2, "ETag": '"etag2"', "Size": 5 * 1024 * 1024},
            {"PartNumber": 3, "ETag": '"etag3"', "Size": 2 * 1024 * 1024},
        ],
    )
    def test_multipart_validation_and_finalizing_conflict(
        self, _mock_list, _mock_create, _mock_bucket
    ):
        init_res = self.client.post(
            "/api/drive/uploads/initiate/",
            {
                "folder_id": "root",
                "filename": "video.mp4",
                "size": 12 * 1024 * 1024,
                "mime_type": "video/mp4",
            },
            format="json",
        )
        file_id = init_res.data["file_id"]

        # Duplicate part numbers rejected
        dup_res = self.client.post(
            f"/api/drive/uploads/{file_id}/complete/",
            {
                "parts": [
                    {"PartNumber": 1, "ETag": '"etag1"'},
                    {"PartNumber": 1, "ETag": '"etag1"'},
                ]
            },
            format="json",
        )
        self.assertEqual(dup_res.status_code, status.HTTP_400_BAD_REQUEST)

        # Mismatched ETag rejected
        bad_etag = self.client.post(
            f"/api/drive/uploads/{file_id}/complete/",
            {
                "parts": [
                    {"PartNumber": 1, "ETag": '"wrong"'},
                    {"PartNumber": 2, "ETag": '"etag2"'},
                    {"PartNumber": 3, "ETag": '"etag3"'},
                ]
            },
            format="json",
        )
        self.assertEqual(bad_etag.status_code, status.HTTP_400_BAD_REQUEST)

        # Status reverted to UPLOADING after recoverable failure
        self.assertEqual(
            FileObject.objects.get(pk=file_id).status, FileObject.Status.UPLOADING
        )

        # FINALIZING guard returns 409 Conflict on concurrent complete/abort
        FileObject.objects.filter(pk=file_id).update(status=FileObject.Status.FINALIZING)
        c_res = self.client.post(
            f"/api/drive/uploads/{file_id}/complete/", {}, format="json"
        )
        a_res = self.client.post(f"/api/drive/uploads/{file_id}/abort/")
        self.assertEqual(c_res.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(a_res.status_code, status.HTTP_409_CONFLICT)

    def test_durable_cleanup_retry_backoff_and_success(self):
        from drive.models import PendingStorageCleanup
        from drive.tasks import process_pending_storage_cleanups_task
        from api.storage import StorageError

        rec = PendingStorageCleanup.objects.create(
            object_key="users/1/files/orphan.bin",
            action=PendingStorageCleanup.Action.DELETE_OBJECT,
            status=PendingStorageCleanup.Status.PENDING,
        )

        with patch("drive.tasks.delete_object", side_effect=StorageError("timeout")):
            done = process_pending_storage_cleanups_task.run(batch_size=10)
        self.assertEqual(done, 0)
        rec.refresh_from_db()
        self.assertEqual(rec.status, PendingStorageCleanup.Status.PENDING)
        self.assertEqual(rec.attempts, 1)
        self.assertTrue(rec.next_retry_at > timezone.now())

        # Make due and succeed on retry
        PendingStorageCleanup.objects.filter(pk=rec.pk).update(
            next_retry_at=timezone.now()
        )
        with patch("drive.tasks.delete_object", return_value=None):
            done2 = process_pending_storage_cleanups_task.run(batch_size=10)
        self.assertEqual(done2, 1)
        rec.refresh_from_db()
        self.assertEqual(rec.status, PendingStorageCleanup.Status.COMPLETED)

    def test_cursor_tampering_oversized_and_filter_mismatch_rejected(self):
        for i in range(4):
            self._make_file(name=f"searchfile-{i}.txt")

        r1 = self.client.get("/api/drive/search/?q=searchfile&page_size=2")
        self.assertEqual(r1.status_code, status.HTTP_200_OK)
        cursor = r1.data["pagination"]["files"]["next_cursor"]
        self.assertTrue(cursor)

        # Tampered cursor -> 400
        tampered = self.client.get(
            f"/api/drive/search/?q=searchfile&files_cursor={cursor}TAMPER"
        )
        self.assertEqual(tampered.status_code, status.HTTP_400_BAD_REQUEST)

        # Oversized cursor -> 400
        huge = "a" * 2500
        oversized = self.client.get(
            f"/api/drive/search/?q=searchfile&files_cursor={huge}"
        )
        self.assertEqual(oversized.status_code, status.HTTP_400_BAD_REQUEST)

        # Filter changed while reusing cursor -> 400
        changed = self.client.get(
            f"/api/drive/search/?q=otherquery&files_cursor={cursor}"
        )
        self.assertEqual(changed.status_code, status.HTTP_400_BAD_REQUEST)

        # Recents endpoint supports cursor pagination
        rec = self.client.get("/api/drive/recent/?page_size=2")
        self.assertEqual(rec.status_code, status.HTTP_200_OK)
        self.assertIn("pagination", rec.data)
        self.assertTrue(rec.data["pagination"]["has_more"])

    def test_user_search_masks_email_unless_exact_query(self):
        res_prefix = self.client.get("/api/drive/share/users/search/?q=reg_b")
        self.assertEqual(res_prefix.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_prefix.data["users"]), 1)
        self.assertIn("***@", res_prefix.data["users"][0]["email"])

        res_exact = self.client.get(
            "/api/drive/share/users/search/?q=reg_bob@example.com"
        )
        self.assertEqual(res_exact.status_code, status.HTTP_200_OK)
        self.assertEqual(len(res_exact.data["users"]), 1)
        self.assertEqual(res_exact.data["users"][0]["email"], "reg_bob@example.com")

    @patch("drive.tasks.generate_zip_export_task.delay")
    @patch("drive.views.generate_download_url", return_value="https://s3.local/zip")
    @patch("drive.tasks.upload_fileobj", return_value={"key": "tmp/zips/z.zip"})
    @patch("drive.tasks.ensure_bucket_ready")
    @patch("drive.services.get_object_body", side_effect=lambda _k: io.BytesIO(b"hello"))
    def test_async_zip_export_and_sync_zip_guards(
        self, _mock_body, _mock_bucket, _mock_upload, _mock_dl, mock_delay
    ):
        from drive.tasks import generate_zip_export_task

        sub = Folder.objects.create(owner=self.alice, parent=self.root, name="Bundle")
        self._make_file(folder=sub, name="a.txt", size=5)
        token = self.client.post(
            "/api/drive/share/public/",
            {"folder_id": str(sub.id)},
            format="json",
        ).data["token"]

        anon = APIClient()

        # Sync ZIP returns 413 when folder exceeds DRIVE_SYNC_ZIP_MAX_BYTES
        with override_settings(DRIVE_SYNC_ZIP_MAX_BYTES=2):
            too_big = anon.get(f"/api/drive/share/public/{token}/download/")
            self.assertEqual(too_big.status_code, status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

        # Async ZIP create returns 202 and executes task to READY
        create_job = anon.post(f"/api/drive/share/public/{token}/download/zip/")
        self.assertEqual(create_job.status_code, status.HTTP_202_ACCEPTED)
        job_id = create_job.data["job_id"]
        mock_delay.assert_called_once_with(job_id)

        result = generate_zip_export_task.run(job_id)
        self.assertEqual(result, "ready")

        poll = anon.get(f"/api/drive/share/public/{token}/download/zip/{job_id}/")
        self.assertEqual(poll.status_code, status.HTTP_200_OK)
        self.assertEqual(poll.data["status"], "ready")
        self.assertEqual(poll.data["download_url"], "https://s3.local/zip")

    def test_rotate_share_link_keys_command(self):
        from django.core.management import call_command

        old_key = Fernet.generate_key().decode("utf-8")
        new_key = Fernet.generate_key().decode("utf-8")
        f = self._make_file(name="rot.txt")

        with override_settings(SHARE_LINK_ENCRYPTION_KEY=old_key):
            create_res = self.client.post(
                "/api/drive/share/public/",
                {"file_id": str(f.id)},
                format="json",
            )
            raw_token = create_res.data["token"]
            link_id = create_res.data["link"]["id"]
            old_ct = ShareLink.objects.get(pk=link_id).token_encrypted

        with override_settings(SHARE_LINK_ENCRYPTION_KEY=f"{new_key},{old_key}"):
            call_command("rotate_share_link_keys")
            new_ct = ShareLink.objects.get(pk=link_id).token_encrypted
            self.assertNotEqual(old_ct, new_ct)

        # Now decryptable using ONLY new_key!
        with override_settings(SHARE_LINK_ENCRYPTION_KEY=new_key):
            self.assertEqual(decrypt_share_token(new_ct), raw_token)
