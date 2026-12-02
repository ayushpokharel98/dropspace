from datetime import timedelta
from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone

from users.models import ActionToken
from users.utils.action_tokens import generate_action_token

User = get_user_model()

class ActionTokenService:
    
    @classmethod
    def create_token(
        cls,
        user,
        purpose: str,
        target_email: str | None = None,
        expires_in: timedelta = timedelta(hours=24),
    ):
        raw_token, token_hash = generate_action_token()
        
        with transaction.atomic():
            locked_user = User.objects.select_for_update().get(
                pk=user.pk
            )
            
            ActionToken.objects.filter(
                user = locked_user,
                purpose = purpose,
                used_at__isnull = True,
                revoked_at__isnull = True
            ).update(revoked_at=timezone.now())
            
            token = ActionToken.objects.create(
                user = locked_user,
                purpose = purpose,
                token_hash = token_hash,
                target_email = target_email or locked_user.email,
                expires_at = timezone.now() + expires_in
            )
            
            if purpose == ActionToken.Purpose.EMAIL_VERIFICATION:
                from users.tasks import send_verification_email_task
                
                transaction.on_commit(
                    lambda: send_verification_email_task.delay(
                        str(locked_user.pk),
                        raw_token,
                        token.target_email
                    )
                )
                
        return token
    
    
    @classmethod
    def verify_email(cls, raw_token: str):
        from users.utils.action_tokens import hash_action_token
        
        token_hash = hash_action_token(raw_token)
        
        with transaction.atomic():
            try:
                token = (
                    ActionToken.objects
                    .select_for_update()
                    .select_related("user")
                    .get(
                        token_hash = token_hash,
                        purpose = ActionToken.Purpose.EMAIL_VERIFICATION,
                    )
                )
            except ActionToken.DoesNotExist:
                return False
            
            if not token.is_valid:
                return False
            
            user = token.user
            
            if token.target_email != user.email:
                token.revoked_at = timezone.now()
                token.save(update_fields=["revoked_at"])
                return False
            
            token.used_at = timezone.now()
            
            token.save(update_fields=["used_at"])
            
            if not user.is_verified:
                user.is_verified = True
                user.save(update_fields=["is_verified"])
                
        return True