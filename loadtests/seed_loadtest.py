"""
Seed realistic test users, folders, files (in RustFS), and shares inside the
isolated load-test stack. NEVER run against production or dev databases.
"""
import io
import json
import os
import sys

import django

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "api.settings")
django.setup()

from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.tokens import RefreshToken

from api.storage import ensure_bucket_ready, generate_object_key, upload_fileobj
from drive.models import FileObject, Folder, UserShare
from drive.services import DrivePublicShareService, get_or_create_root_folder

User = get_user_model()
USER_COUNT = int(os.environ.get("LOADTEST_USER_COUNT", "100"))
PAYLOAD_BYTES = b"D" * 4096


def main():
    if "loadtest" not in settings.SECRET_KEY and os.environ.get("POSTGRES_DB") != "dropspace_lt":
        print("Refusing to seed non-loadtest environment.", file=sys.stderr)
        sys.exit(1)

    ensure_bucket_ready()
    users = []
    manifest = {"users": [], "public_tokens": [], "rustfs_keys": []}

    for i in range(USER_COUNT):
        email = f"ltuser{i}@loadtest.local"
        username = f"ltuser{i}"
        user, created = User.objects.get_or_create(
            email=email,
            defaults={
                "username": username,
                "first_name": f"Load{i}",
                "last_name": "Tester",
                "is_verified": True,
            },
        )
        if created:
            user.set_password("LoadTestPass#123!")
            user.save(update_fields=["password"])
        root = get_or_create_root_folder(user)
        sub, _ = Folder.objects.get_or_create(
            owner=user, parent=root, name="Projects", defaults={"is_trashed": False}
        )

        # Create 2 sample files per user for first 50 users (keeps tmpfs lean)
        first_file = FileObject.objects.filter(owner=user, status=FileObject.Status.COMPLETED).first()
        if not first_file and i < 50:
            key = generate_object_key(prefix=f"users/{user.pk}/files", extension=".txt")
            upload_fileobj(io.BytesIO(PAYLOAD_BYTES), object_key=key, content_type="text/plain")
            first_file = FileObject.objects.create(
                owner=user,
                folder=sub,
                original_name=f"doc_{i}.txt",
                object_key=key,
                mime_type="text/plain",
                size=len(PAYLOAD_BYTES),
                status=FileObject.Status.COMPLETED,
            )
            manifest["rustfs_keys"].append(key)

        access_token = str(RefreshToken.for_user(user).access_token)
        users.append((user, sub, first_file, access_token))
        manifest["users"].append(
            {
                "id": user.pk,
                "email": email,
                "username": username,
                "access": access_token,
                "folder_id": str(sub.pk),
                "file_id": str(first_file.pk) if first_file else None,
            }
        )

    # Create public share links and user shares
    for i in range(min(20, len(users))):
        u, sub, fobj, _ = users[i]
        if fobj:
            link = DrivePublicShareService.create_link(u, shared_file_id=fobj.pk)
            manifest["public_tokens"].append(link._raw_token)
            peer = users[(i + 1) % len(users)][0]
            UserShare.objects.get_or_create(
                owner=u,
                recipient=peer,
                shared_file=fobj,
                defaults={"permission": UserShare.Permission.DOWNLOAD},
            )

    print(json.dumps(manifest))


if __name__ == "__main__":
    main()
