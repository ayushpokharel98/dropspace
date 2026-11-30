from django.contrib.auth import get_user_model
from rest_framework import serializers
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

    def get_profile_picture(self, obj):
        if not obj.profile_picture_key:
            return None

        request = self.context.get("request")

        path = reverse("profile-picture", kwargs={"user_id": obj.pk})

        if request:
            return request.build_absolute_uri(path)

        return path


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

        allowed_formats = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp",
        }

        content_type = getattr(image, "content_type", None)

        if content_type not in allowed_formats:
            raise serializers.ValidationError(
                "Only JPEG, PNG and WebP images are allowed."
            )

        return image
