from django.db import transaction
from django.contrib.auth import get_user_model
from users.services.action_token_service import ActionTokenService
from users.models import ActionToken

User = get_user_model()

class AuthService:
    @classmethod
    @transaction.atomic
    def register(cls, **data):
        from drive.services import get_or_create_root_folder

        data["email"] = data["email"].strip().lower()
        user = User.objects.create_user(**data)
        get_or_create_root_folder(user)
        ActionTokenService.create_token(
            user=user,
            purpose=ActionToken.Purpose.EMAIL_VERIFICATION,
            target_email=user.email
        )
        return user
            