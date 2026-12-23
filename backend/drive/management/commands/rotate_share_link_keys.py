from __future__ import annotations

from django.core.management.base import BaseCommand

from drive.crypto import ShareTokenDecryptionError, _get_fernet
from drive.models import ShareLink


class Command(BaseCommand):
    help = (
        "Re-encrypt ShareLink.token_encrypted values under the primary (first) key "
        "in SHARE_LINK_ENCRYPTION_KEY using MultiFernet rotation."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--batch-size",
            type=int,
            default=500,
            help="Number of records to fetch per batch (default: 500).",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Verify decryption and count links that would be rotated without saving.",
        )

    def handle(self, *args, **options):
        batch_size: int = max(1, options["batch_size"])
        dry_run: bool = options["dry_run"]
        fernet = _get_fernet()

        rotated = 0
        failed = 0
        scanned = 0

        qs = ShareLink.objects.exclude(token_encrypted="").order_by("created_at", "id")
        for link in qs.iterator(chunk_size=batch_size):
            scanned += 1
            try:
                new_encrypted = fernet.rotate(
                    link.token_encrypted.encode("utf-8")
                ).decode("utf-8")
            except Exception as exc:
                failed += 1
                self.stderr.write(
                    self.style.ERROR(
                        f"Failed to rotate ShareLink {link.pk}: {exc}"
                    )
                )
                continue

            if new_encrypted != link.token_encrypted:
                rotated += 1
                if not dry_run:
                    ShareLink.objects.filter(pk=link.pk).update(
                        token_encrypted=new_encrypted
                    )

        mode = "DRY RUN: " if dry_run else ""
        self.stdout.write(
            self.style.SUCCESS(
                f"{mode}Scanned {scanned} ShareLink(s); rotated={rotated}, failed={failed}."
            )
        )
        if failed:
            raise ShareTokenDecryptionError(
                f"{failed} ShareLink record(s) could not be decrypted with current key ring."
            )
