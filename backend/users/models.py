from django.db import models
from django.contrib.auth.models import AbstractUser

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
    gender = models.CharField(choices=GenderChoice.choices, max_length=20)
    dob = models.DateField(null=True, blank=True)
    profile_picture_key = models.CharField(max_length=512, blank=True)
    
    auth_provider = models.CharField(choices=AuthProvider.choices, max_length=10)
    
    is_verified = models.BooleanField(default=False)
    
    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["username"]
    
    @property
    def full_name(self):
        return f"{self.first_name} {self.last_name}"
    
    def __str__(self):
        return self.email
