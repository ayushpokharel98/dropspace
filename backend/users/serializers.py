from django.contrib.auth import get_user_model
from rest_framework import serializers
from django.contrib.auth.password_validation import validate_password
from users.services.auth_service import AuthService

User = get_user_model()

class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["username", "email", "first_name", "last_name", "full_name", "gender", "dob", "last_login", "date_joined", "is_verified"]
        
class UserRegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, validators = [validate_password])
    
    class Meta:
        fields = ["username", "email", "first_name", "last_name", "password"]
        model = User
        
    def create(self, validated_data):
        return AuthService.register(**validated_data)