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
        verification_url = (
            f"{settings.FRONTEND_URL}/verify-email#token={raw_token}"
        )
        
        context = {
            "user": user,
            "verification_url": verification_url
        }
        
        subject = "Verify your DropSpace email address"
        
        text_content = render_to_string(
            "emails/verify_email.txt",
            context
        )
        
        html_content = render_to_string(
            "emails/verify_email.html",
            context,
        )
        
        email = EmailMultiAlternatives(
            subject=subject,
            body=text_content,
            from_email=settings.DEFAULT_FROM_EMAIL,
            to=[target_email]
        )
        
        email.attach_alternative(html_content, "text/html")
        email.send(fail_silently=False)