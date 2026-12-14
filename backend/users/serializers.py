from django.contrib.auth import get_user_model
from rest_framework import serializers
from rest_framework.validators import UniqueValidator
from django.contrib.auth.password_validation import validate_password
from users.services.auth_service import AuthService
from django.urls import reverse

User = get_user_model()


class UserSerializer(serializers.ModelSerializer):
    profile_picture = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "username",
            "email",
            "first_name",
            "last_name",
            "full_name",
            "gender",
            "dob",
            "last_login",
            "date_joined",
            "is_verified",
            "profile_picture",
        ]
        read_only_fields = fields

    def get_profile_picture(self, obj):
        if not obj.profile_picture_key:
            return None
        request = self.context.get("request")
        path = reverse("profile-picture", kwargs={"user_id": obj.pk})
        return request.build_absolute_uri(path) if request else path


class UserProfileUpdateSerializer(serializers.ModelSerializer):
    username = serializers.CharField(
        max_length=20, validators=[UniqueValidator(queryset=User.objects.all())]
    )
    email = serializers.EmailField(
        validators=[UniqueValidator(queryset=User.objects.all())]
    )
    gender = serializers.ChoiceField(
        choices=User.GenderChoice.choices, allow_blank=True, required=False
    )
    dob = serializers.DateField(allow_null=True, required=False)
    profile_picture = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "username",
            "email",
            "first_name",
            "last_name",
            "full_name",
            "gender",
            "dob",
            "last_login",
            "date_joined",
            "is_verified",
            "profile_picture",
        ]
        read_only_fields = [
            "full_name",
            "last_login",
            "date_joined",
            "is_verified",
            "profile_picture",
            "email"
        ]
        extra_kwargs = {
            "first_name": {"max_length": 25},
            "last_name": {"max_length": 25},
        }

    def get_profile_picture(self, obj):
        if not obj.profile_picture_key:
            return None
        request = self.context.get("request")
        path = reverse("profile-picture", kwargs={"user_id": obj.pk})
        return request.build_absolute_uri(path) if request else path


class UserRegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, validators=[validate_password])

    class Meta:
        fields = ["username", "email", "first_name", "last_name", "password"]
        model = User

    def create(self, validated_data):
        return AuthService.register(**validated_data)


class ProfilePictureUploadSerializer(serializers.Serializer):
    profile_picture = serializers.ImageField()
    MAX_SIZE = 20 * 1024 * 1024

    def validate_profile_picture(self, image):
        if image.size > self.MAX_SIZE:
            raise serializers.ValidationError(
                "Profile picture must be 20 MiB or smaller."
            )
        if getattr(image, "content_type", None) not in {
            "image/jpeg",
            "image/png",
            "image/webp",
        }:
            raise serializers.ValidationError(
                "Only JPEG, PNG and WebP images are allowed."
            )
        return image


class VerifyEmailSerializer(serializers.Serializer):
    token = serializers.CharField(write_only=True, trim_whitespace=True, max_length=512)


class ResendVerificationSerializer(serializers.Serializer):
    email = serializers.EmailField()


class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()


class PasswordRequestConfirmSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=512)

    new_password = serializers.CharField(
        write_only=True, validators=[validate_password]
    )
    

class EmailChangeRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()
    
    def validate_email(self, value):
        if(User.objects.filter(email=value).exists()):
            raise serializers.ValidationError(
                "This email is already in use."
            )
        
        return value
    
class EmailChangeConfirmSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=512)