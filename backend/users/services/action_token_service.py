from datetime import timedelta
from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone

from users.models import ActionToken
from users.utils.action_tokens import generate_action_token
from rest_framework.exceptions import Throttled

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
            
            if purpose == ActionToken.Purpose.EMAIL_CHANGE:
                last_change = locked_user.last_email_change_at
                if last_change:
                    allowed_at = last_change + timedelta(days=90)

                    if timezone.now() < allowed_at:
                        raise Throttled(
                            detail={
                                "detail": "You can change your email after your cooldown expires.",
                                "allowed_at": allowed_at,
                            }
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
            
            if purpose in ActionToken.Purpose.values:
                from users.tasks import send_action_token_email_task
                
                transaction.on_commit(
                    lambda: send_action_token_email_task.delay(
                        purpose=purpose,
                        user_id=str(locked_user.pk),
                        raw_token=raw_token,
                        target_email=token.target_email,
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
    
    
    @classmethod
    def reset_password(cls, raw_token:str, new_password:str):
        from users.utils.action_tokens import hash_action_token
        from rest_framework_simplejwt.token_blacklist.models import OutstandingToken, BlacklistedToken
        
        token_hash = hash_action_token(raw_token)
        
        with transaction.atomic():
            try:
                token = (
                    ActionToken.objects
                    .select_for_update()
                    .select_related("user")
                    .get(
                        token_hash=token_hash,
                        purpose=ActionToken.Purpose.PASSWORD_RESET
                    )
                )
            except ActionToken.DoesNotExist:
                return False
            
            if not token.is_valid:
                return False
            
            user = User.objects.select_for_update().get(pk=token.user.id)
            
            token.used_at = timezone.now()
            token.save(update_fields=["used_at"])
            
            user.set_password(new_password)
            user.save(update_fields=["password"])
            
            outstanding = OutstandingToken.objects.filter(user=user)
            
            for outstanding_token in outstanding:
                BlacklistedToken.objects.get_or_create(
                    token=outstanding_token
                )
                
            ActionToken.objects.filter(
                user = user,
                purpose = ActionToken.Purpose.PASSWORD_RESET,
                used_at__isnull = True,
                revoked_at__isnull = True
            ).exclude(pk=token.pk).update(
                revoked_at = timezone.now()
            )
            
        return True
    

    @classmethod
    def confirm_email_change(cls, raw_token: str):
        from users.utils.action_tokens import hash_action_token

        token_hash = hash_action_token(raw_token)

        with transaction.atomic():
            try:
                token = (
                    ActionToken.objects
                    .select_for_update()
                    .select_related("user")
                    .get(
                        token_hash=token_hash,
                        purpose=ActionToken.Purpose.EMAIL_CHANGE,
                    )
                )
            except ActionToken.DoesNotExist:
                return False

            if not token.is_valid or not token.target_email:
                return False

            user = User.objects.select_for_update().get(
                pk=token.user_id
            )

            # Recheck uniqueness at redemption time.
            # Another account could have claimed the address
            # after the request was made.
            if User.objects.filter(
                email__iexact=token.target_email
            ).exclude(pk=user.pk).exists():
                token.revoked_at = timezone.now()
                token.save(update_fields=["revoked_at"])
                return False

            user.email = token.target_email
            user.last_email_change_at = timezone.now()
            user.save(update_fields=["email", "last_email_change_at"])

            token.used_at = timezone.now()
            token.save(update_fields=["used_at"])

            # Revoke older pending email-change requests.
            ActionToken.objects.filter(
                user=user,
                purpose=ActionToken.Purpose.EMAIL_CHANGE,
                used_at__isnull=True,
                revoked_at__isnull=True,
            ).exclude(pk=token.pk).update(
                revoked_at=timezone.now()
            )

        return True
