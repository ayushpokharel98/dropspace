from rest_framework.permissions import BasePermission


class IsVerifiedUser(BasePermission):
    message = "Please verify your email address before accessing DropSpace files."

    def has_permission(self, request, view) -> bool:
        user = request.user
        return bool(user and user.is_authenticated and getattr(user, "is_verified", False))
