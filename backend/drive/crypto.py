from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured


class ShareTokenDecryptionError(Exception):
    """Raised when an encrypted share token is missing or cannot be decrypted."""


def _get_fernet() -> MultiFernet:
    raw_keys = getattr(settings, "SHARE_LINK_ENCRYPTION_KEY", "") or ""
    key_list = [k.strip() for k in raw_keys.split(",") if k.strip()]
    if not key_list:
        raise ImproperlyConfigured(
            "SHARE_LINK_ENCRYPTION_KEY must be configured in settings / environment."
        )
    try:
        fernets = [Fernet(k.encode("utf-8")) for k in key_list]
    except (ValueError, TypeError) as exc:
        raise ImproperlyConfigured(
            "SHARE_LINK_ENCRYPTION_KEY must contain valid 32-byte url-safe base64 Fernet key(s)."
        ) from exc
    return MultiFernet(fernets)


def encrypt_share_token(raw_token: str) -> str:
    if not raw_token:
        raise ValueError("raw_token cannot be empty.")
    return _get_fernet().encrypt(raw_token.encode("utf-8")).decode("utf-8")


def decrypt_share_token(token_encrypted: str) -> str:
    if not token_encrypted:
        raise ShareTokenDecryptionError("Encrypted token is empty.")
    try:
        return _get_fernet().decrypt(token_encrypted.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise ShareTokenDecryptionError(
            "Failed to decrypt share token."
        ) from exc
