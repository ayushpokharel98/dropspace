import uuid
from django.db import models
from django.contrib.auth.models import AbstractUser
from django.contrib.auth import get_user_model
from django.utils import timezone

class CustomUser(AbstractUser):
    class AuthProvider(models.TextChoices):
        EMAIL = "email", "Email"
        GOOGLE = "google", "Google"
    
    class GenderChoice(models.TextChoices):
        MALE = "male", "Male"
        FEMALE = "female", "Female"
        NOT_SPECIFIED = "not specified", "Not Specified" 
    
    username = models.CharField(max_length=20, unique=True)
    
    email = models.EmailField(unique=True)

    first_name = models.CharField(max_length=25)
    last_name = models.CharField(max_length=25)
    gender = models.CharField(choices=GenderChoice.choices, max_length=20, default=GenderChoice.NOT_SPECIFIED)
    dob = models.DateField(null=True, blank=True)
    profile_picture_key = models.CharField(max_length=512, blank=True)
    
    auth_provider = models.CharField(choices=AuthProvider.choices, max_length=10, default=AuthProvider.EMAIL)
    
    is_verified = models.BooleanField(default=False)
    
    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["username"]
    
    @property
    def full_name(self):
        return f"{self.first_name} {self.last_name}"
    
    def __str__(self):
        return self.email

User = get_user_model()

class ActionToken(models.Model):
    class Purpose(models.TextChoices):
        EMAIL_VERIFICATION = "email_verification", "Email Verification"
        PASSWORD_RESET = "password_reset", "Password Reset"
        EMAIL_CHANGE = "email_change", "Email Change"
    
    id = models.UUIDField(
        primary_key=True,
        default=uuid.uuid4,
        editable=False
    )
    
    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name="action_tokens"
    )
    
    purpose = models.CharField(
        choices=Purpose.choices,
        max_length=30
    )
    
    token_hash = models.CharField(
        max_length=64,
        unique=True
    )
    
    target_email = models.EmailField(null=True, blank=True)
    
    created_at = models.DateTimeField(auto_now_add=True)
    
    expires_at = models.DateTimeField()
    
    used_at = models.DateTimeField(null=True, blank=True)
    
    revoked_at = models.DateTimeField(null=True, blank=True)
    
    class Meta:
        indexes = [
            models.Index(
                fields=["user", "purpose"],
                name="action_user_purpose_idx"
            ),
            models.Index(
                fields=["expires_at"],
                name="action_expires_idx"
            )
        ]
        
    @property
    def is_valid(self):
        now = timezone.now()
        
        return (
            self.used_at is None 
            and self.revoked_at is None
            and self.expires_at > now
        )
    
    def __str__(self):
        return f"{self.uesr.email} - {self.purpose}"