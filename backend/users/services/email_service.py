from django.conf import settings
from django.core.mail import EmailMultiAlternatives
from django.template.loader import render_to_string


class EmailService:

    @staticmethod
    def send_verification_email(
        user,
        raw_token: str,
        target_email: str,
    ):
        action_url = f"{settings.FRONTEND_URL}/verify-email#token={raw_token}"

        context = {"user": user, "verification_url": action_url}

        EmailService._send_action_email(
            subject="Verify your DropSpace email address",
            template_prefix="emails/verify_email",
            context=context,
            target_email=target_email,
        )

    @staticmethod
    def send_password_reset_email(user, raw_token: str, target_email: str):
        print("Function called")
        reset_url = f"{settings.FRONTEND_URL}/reset-password#token={raw_token}"
        context = {"user": user, "action_url": reset_url}
        print(context)

        EmailService._send_action_email(
            subject="Reset your DropSpace password",
            template_prefix="emails/password_reset",
            context=context,
            target_email=target_email,
        )
        print("Email sent")

    @staticmethod
    def send_email_change_email(user, raw_token, target_email):
        verification_url = (
            f"{settings.FRONTEND_URL.rstrip('/')}"
            f"/confirm-email-change#token={raw_token}"
        )

        context = {
            "user": user,
            "action_url": verification_url,
        }

        EmailService._send_action_email(
            subject="Confirm your new DropSpace email",
            template_prefix="emails/email_change",
            context=context,
            target_email=target_email,
        )

    @staticmethod
    def _send_action_email(subject, template_prefix, context, target_email):
        text_content = render_to_string(f"{template_prefix}.txt", context)

        html_content = render_to_string(f"{template_prefix}.html", context)

        email = EmailMultiAlternatives(
            subject=subject,
            body=text_content,
            from_email=settings.DEFAULT_FROM_EMAIL,
            to=[target_email],
        )

        email.attach_alternative(html_content, "text/html")
        email.send(fail_silently=False)
