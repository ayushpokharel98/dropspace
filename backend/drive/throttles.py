from rest_framework.exceptions import ParseError
from rest_framework.throttling import UserRateThrottle


class UserSearchThrottle(UserRateThrottle):
    scope = "share_user_search"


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
