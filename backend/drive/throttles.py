from rest_framework.exceptions import ParseError
from rest_framework.throttling import AnonRateThrottle, SimpleRateThrottle, UserRateThrottle

from users.utils.action_tokens import hash_action_token


class UserSearchThrottle(UserRateThrottle):
    scope = "share_user_search"


class DriveSearchThrottle(UserRateThrottle):
    scope = "drive_search"


class OwnerPublicLinkThrottle(UserRateThrottle):
    scope = "owner_public_link"


class ShareCreateThrottle(UserRateThrottle):
    scope = "share_create"


class BulkShareThrottle(UserRateThrottle):
    scope = "share_bulk"

    def allow_request(self, request, view):
        if request.method != "POST":
            return True
        try:
            data = request.data
        except ParseError:
            return True
        if not isinstance(data, dict):
            return True
        recipient_ids = data.get("recipient_ids") or []
        recipients = data.get("recipients") or []
        id_count = len(recipient_ids) if isinstance(recipient_ids, list) else 0
        name_count = len(recipients) if isinstance(recipients, list) else 0
        if id_count + name_count <= 1:
            return True
        return super().allow_request(request, view)


class ShareUpdateThrottle(UserRateThrottle):
    scope = "share_update"


class ShareRevokeThrottle(UserRateThrottle):
    scope = "share_revoke"


class PublicShareReadThrottle(AnonRateThrottle):
    scope = "public_share_read"


class PublicShareDownloadThrottle(AnonRateThrottle):
    scope = "public_share_download"


class PublicShareZipThrottle(AnonRateThrottle):
    scope = "public_share_zip"


class PublicShareVerifyIPThrottle(AnonRateThrottle):
    scope = "public_share_verify_ip"


class PublicShareVerifyTokenThrottle(SimpleRateThrottle):
    """Per-(client IP, share token) brute-force limiter backed by Redis cache."""

    scope = "public_share_verify_token"

    def get_cache_key(self, request, view):
        raw_token = (view.kwargs.get("raw_token") or "").strip()
        if not raw_token:
            return None
        token_key = hash_action_token(raw_token)[:24]
        ident = self.get_ident(request)
        return self.cache_format % {
            "scope": self.scope,
            "ident": f"{ident}:{token_key}",
        }
