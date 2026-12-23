import logging
from datetime import timedelta

from celery import shared_task
from django.contrib.auth import get_user_model
from django.db.models import Q
from django.utils import timezone

from users.models import ActionToken
from users.services.email_service import EmailService

logger = logging.getLogger(__name__)
User = get_user_model()


@shared_task(
    bind=True,
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_backoff_max=600,
    retry_jitter=True,
    max_retries=5,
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
    except User.DoesNotExist:
        logger.info("Skipping action email (%s): user %s no longer exists.", purpose, user_id)
        return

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
            target_email=target_email,
        )
    else:
        logger.warning("Unknown action token email purpose: %s", purpose)


@shared_task
def cleanup_expired_action_tokens_task(batch_size: int = 500) -> int:
    """Delete expired, used, or revoked ActionToken rows older than 7 days."""
    cutoff = timezone.now() - timedelta(days=7)
    total_deleted = 0

    while True:
        ids = list(
            ActionToken.objects.filter(
                Q(expires_at__lt=cutoff)
                | Q(used_at__lt=cutoff)
                | Q(revoked_at__lt=cutoff)
            )
            .order_by("created_at")
            .values_list("id", flat=True)[:batch_size]
        )
        if not ids:
            break
        deleted, _ = ActionToken.objects.filter(id__in=ids).delete()
        total_deleted += deleted
        if len(ids) < batch_size:
            break

    return total_deleted
