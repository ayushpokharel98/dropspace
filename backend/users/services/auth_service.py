from django.db import transaction
from django.contrib.auth import get_user_model
from users.services.action_token_service import ActionTokenService
from users.models import ActionToken

User = get_user_model()

class AuthService:
    @classmethod
    @transaction.atomic
    def register(cls, **data):
        user = User.objects.create_user(**data)
        ActionTokenService.create_token(
            user=user,
            purpose=ActionToken.Purpose.EMAIL_VERIFICATION,
            target_email=user.email
        )
        return user
            