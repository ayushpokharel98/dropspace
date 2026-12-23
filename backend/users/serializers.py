import re

from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.urls import reverse
from PIL import Image, UnidentifiedImageError
from rest_framework import serializers
from rest_framework.validators import UniqueValidator

from users.services.auth_service import AuthService

User = get_user_model()

USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
ALLOWED_IMAGE_FORMATS = {
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/webp": "WEBP",
}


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
        min_length=2,
        max_length=20,
        trim_whitespace=True,
        validators=[UniqueValidator(queryset=User.objects.all(), lookup="iexact")],
    )
    email = serializers.EmailField(read_only=True)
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
            "email",
        ]
        extra_kwargs = {
            "first_name": {"max_length": 25, "trim_whitespace": True},
            "last_name": {"max_length": 25, "trim_whitespace": True},
        }

    def validate_username(self, value: str) -> str:
        cleaned = value.strip()
        if not USERNAME_RE.fullmatch(cleaned):
            raise serializers.ValidationError(
                "Username may only contain letters, numbers, dots, underscores, and hyphens."
            )
        return cleaned

    def validate_first_name(self, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("First name cannot be empty.")
        return cleaned

    def validate_last_name(self, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("Last name cannot be empty.")
        return cleaned

    def validate_gender(self, value: str) -> str:
        return value or User.GenderChoice.NOT_SPECIFIED

    def get_profile_picture(self, obj):
        if not obj.profile_picture_key:
            return None
        request = self.context.get("request")
        path = reverse("profile-picture", kwargs={"user_id": obj.pk})
        return request.build_absolute_uri(path) if request else path


class UserRegisterSerializer(serializers.ModelSerializer):
    username = serializers.CharField(
        min_length=2,
        max_length=20,
        trim_whitespace=True,
    )
    email = serializers.EmailField(trim_whitespace=True)
    first_name = serializers.CharField(max_length=25, trim_whitespace=True)
    last_name = serializers.CharField(max_length=25, trim_whitespace=True)
    password = serializers.CharField(write_only=True, min_length=8)

    class Meta:
        fields = ["username", "email", "first_name", "last_name", "password"]
        model = User

    def validate_username(self, value: str) -> str:
        cleaned = value.strip()
        if not USERNAME_RE.fullmatch(cleaned):
            raise serializers.ValidationError(
                "Username may only contain letters, numbers, dots, underscores, and hyphens."
            )
        if User.objects.filter(username__iexact=cleaned).exists():
            raise serializers.ValidationError("This username is already taken.")
        return cleaned

    def validate_email(self, value: str) -> str:
        normalized = value.strip().lower()
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError(
                "An account with this email already exists."
            )
        return normalized

    def validate_first_name(self, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("First name cannot be empty.")
        return cleaned

    def validate_last_name(self, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise serializers.ValidationError("Last name cannot be empty.")
        return cleaned

    def validate(self, attrs):
        candidate_user = User(
            username=attrs.get("username", ""),
            email=attrs.get("email", ""),
            first_name=attrs.get("first_name", ""),
            last_name=attrs.get("last_name", ""),
        )
        validate_password(attrs["password"], user=candidate_user)
        return attrs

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
        declared_mime = getattr(image, "content_type", None)
        expected_format = ALLOWED_IMAGE_FORMATS.get(declared_mime)
        if not expected_format:
            raise serializers.ValidationError(
                "Only JPEG, PNG and WebP images are allowed."
            )

        try:
            image.seek(0)
            with Image.open(image) as img:
                actual_format = (img.format or "").upper()
                img.verify()
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
            raise serializers.ValidationError(
                "Uploaded file is not a valid image."
            ) from exc
        finally:
            image.seek(0)

        if actual_format != expected_format:
            raise serializers.ValidationError(
                "Image contents do not match the declared file type."
            )

        return image


class VerifyEmailSerializer(serializers.Serializer):
    token = serializers.CharField(write_only=True, trim_whitespace=True, max_length=512)


class ResendVerificationSerializer(serializers.Serializer):
    email = serializers.EmailField(trim_whitespace=True)

    def validate_email(self, value: str) -> str:
        return value.strip().lower()


class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField(trim_whitespace=True)

    def validate_email(self, value: str) -> str:
        return value.strip().lower()


class PasswordRequestConfirmSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=512, trim_whitespace=True)
    new_password = serializers.CharField(
        write_only=True, validators=[validate_password]
    )


class EmailChangeRequestSerializer(serializers.Serializer):
    email = serializers.EmailField(trim_whitespace=True)

    def validate_email(self, value: str) -> str:
        normalized = value.strip().lower()
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError("This email is already in use.")
        return normalized


class EmailChangeConfirmSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=512, trim_whitespace=True)
