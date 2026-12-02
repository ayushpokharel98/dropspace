from celery import shared_task
from django.contrib.auth import get_user_model
from users.services.email_service import EmailService

User = get_user_model()

@shared_task(
    bind=True,
    max_retries = 5,
    default_retry_delay = 60,
)
def send_action_token_email_task(
    self, 
    purpose,
    user_id,
    raw_token,
    target_email,
):
    try:
        user = User.objects.get(pk=user_id)
        
        if purpose == "password_reset":
            EmailService.send_password_reset_email(
                user=user,
                raw_token=raw_token,
                target_email=target_email,
            )
        elif purpose == "email_change":    
            EmailService.send_email_change_email(
                user=user,
                raw_token=raw_token,
                target_email=target_email,
            )
        elif purpose == "email_verification":
            EmailService.send_verification_email(
                user=user,
                raw_token=raw_token,
                target_email=target_email
            )

    except User.DoesNotExist:
        return

    except Exception as exc:
        raise self.retry(exc=exc)