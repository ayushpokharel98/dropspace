from django.db import transaction
from django.contrib.auth import get_user_model

User = get_user_model()

class AuthService:
    @classmethod
    def register(**data):
        user = User.objects.create_user(**data)
        
        return user
            