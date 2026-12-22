from django.urls import reverse
from django.utils import timezone
from rest_framework import serializers
from drive.models import FileObject, Folder, ShareLink
from drive.crypto import ShareTokenDecryptionError, decrypt_share_token

class FolderSerializer(serializers.ModelSerializer):
    parent_id = serializers.UUIDField(read_only=True)

    class Meta:
        model = Folder
        fields = [
            "id",
            "name",
            "parent_id",
            "is_root",
            "is_starred",
            "is_trashed",
            "trashed_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class FileObjectSerializer(serializers.ModelSerializer):
    name = serializers.CharField(source="original_name", read_only=True)
    folder_id = serializers.UUIDField(read_only=True)
    folder_name = serializers.CharField(source="folder.name", read_only=True)

    class Meta:
        model = FileObject
        fields = [
            "id",
            "name",
            "original_name",
            "folder_id",
            "folder_name",
            "mime_type",
            "size",
            "is_starred",
            "is_trashed",
            "trashed_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class CreateFolderSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, trim_whitespace=True)
    parent_id = serializers.CharField(required=False, allow_blank=True, allow_null=True)


class UpdateFolderSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, required=False, trim_whitespace=True)
    parent_id = serializers.CharField(required=False)
    is_starred = serializers.BooleanField(required=False)


class UpdateFileSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, required=False, trim_whitespace=True)
    folder_id = serializers.CharField(required=False)
    is_starred = serializers.BooleanField(required=False)


class InitiateUploadSerializer(serializers.Serializer):
    folder_id = serializers.CharField(required=False, allow_blank=True, allow_null=True)
    filename = serializers.CharField(max_length=255, trim_whitespace=True)
    size = serializers.IntegerField(min_value=0)
    mime_type = serializers.CharField(
        max_length=127,
        required=False,
        allow_blank=True,
        default="application/octet-stream",
    )


class PartUrlsRequestSerializer(serializers.Serializer):
    part_number = serializers.IntegerField(min_value=1, max_value=10000, required=False)
    part_numbers = serializers.ListField(
        child=serializers.IntegerField(min_value=1, max_value=10000),
        required=False,
        max_length=50,
    )

    def validate(self, attrs):
        single = attrs.get("part_number")
        batch = attrs.get("part_numbers")
        if single is None and not batch:
            raise serializers.ValidationError(
                "Provide either 'part_number' or 'part_numbers'."
            )
        merged = list(batch or [])
        if single is not None and single not in merged:
            merged.append(single)
        attrs["resolved_part_numbers"] = sorted(set(merged))
        return attrs


class CompletedPartItemSerializer(serializers.Serializer):
    PartNumber = serializers.IntegerField(min_value=1, max_value=10000)
    ETag = serializers.CharField(required=False, allow_blank=True, default="")


class CompleteUploadSerializer(serializers.Serializer):
    parts = CompletedPartItemSerializer(many=True, required=False, default=list)


class PublicSharedFolderSerializer(serializers.ModelSerializer):
    parent_id = serializers.UUIDField(read_only=True)

    class Meta:
        model = Folder
        fields = [
            "id",
            "name",
            "parent_id",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class PublicSharedFileSerializer(serializers.ModelSerializer):
    name = serializers.CharField(source="original_name", read_only=True)
    folder_id = serializers.UUIDField(read_only=True)

    class Meta:
        model = FileObject
        fields = [
            "id",
            "name",
            "original_name",
            "folder_id",
            "mime_type",
            "size",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields


class PublicShareLinkSerializer(serializers.ModelSerializer):
    shared_by = serializers.CharField(
        source="created_by.username",
        read_only=True,
    )
    shared_by_profile_picture = serializers.SerializerMethodField()
    is_active = serializers.BooleanField(read_only=True)
    is_password_protected = serializers.BooleanField(read_only=True)
    item_type = serializers.SerializerMethodField()

    class Meta:
        model = ShareLink
        fields = [
            "id",
            "shared_by",
            "shared_by_profile_picture",
            "shared_folder",
            "shared_file",
            "item_type",
            "is_active",
            "is_password_protected",
            "allow_download",
            "expires_at",
            "created_at",
        ]
        read_only_fields = fields

    def get_item_type(self, obj) -> str:
        return "folder" if obj.shared_folder_id else "file"

    def get_shared_by_profile_picture(self, obj):
        if not obj.created_by.profile_picture_key:
            return None

        request = self.context.get("request")

        path = reverse(
            "profile-picture",
            kwargs={"user_id": obj.created_by_id},
        )

        return request.build_absolute_uri(path) if request else path


class OwnerShareLinkSerializer(PublicShareLinkSerializer):
    token = serializers.SerializerMethodField()
    item_name = serializers.SerializerMethodField()
    item_mime_type = serializers.SerializerMethodField()
    item_size = serializers.SerializerMethodField()
    item_is_trashed = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()

    class Meta(PublicShareLinkSerializer.Meta):
        fields = [
            "id",
            "token",
            "shared_by",
            "shared_by_profile_picture",
            "shared_folder",
            "shared_file",
            "item_type",
            "item_name",
            "item_mime_type",
            "item_size",
            "item_is_trashed",
            "status",
            "is_active",
            "is_password_protected",
            "allow_download",
            "expires_at",
            "revoked_at",
            "created_at",
        ]
        read_only_fields = fields

    def get_item_name(self, obj) -> str | None:
        if obj.shared_folder_id and obj.shared_folder:
            return obj.shared_folder.name
        if obj.shared_file_id and obj.shared_file:
            return obj.shared_file.original_name
        return None

    def get_item_mime_type(self, obj) -> str | None:
        if obj.shared_file_id and obj.shared_file:
            return obj.shared_file.mime_type
        return None

    def get_item_size(self, obj) -> int | None:
        if obj.shared_file_id and obj.shared_file:
            return int(obj.shared_file.size)
        return None

    def get_item_is_trashed(self, obj) -> bool:
        target = obj.target
        return bool(target and target.is_trashed)

    def get_status(self, obj) -> str:
        if obj.revoked_at is not None:
            return "revoked"
        target = obj.target
        if target is None or target.is_trashed:
            return "trashed"
        if obj.expires_at and obj.expires_at <= timezone.now():
            return "expired"
        return "active"

    def get_token(self, obj) -> str | None:
        request = self.context.get("request")
        if request is not None:
            user = getattr(request, "user", None)
            if not user or not user.is_authenticated or user.pk != obj.created_by_id:
                return None

        cached = getattr(obj, "_raw_token", None)
        if cached:
            return cached

        try:
            return decrypt_share_token(obj.token_encrypted)
        except ShareTokenDecryptionError:
            return None


ShareLinkSerializer = OwnerShareLinkSerializer

class CreatePublicLinkSerializer(serializers.Serializer):
    folder_id = serializers.UUIDField(required=False, allow_null=True)
    file_id = serializers.UUIDField(required=False, allow_null=True)

    password = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        write_only=True,
        max_length=128,
    )

    expires_in = serializers.IntegerField(
        required=False,
        allow_null=True,
        min_value=1,
    )

    allow_download = serializers.BooleanField(
        required=False,
        default=True,
    )
    
    def validate_password(self, value):
            if value is None or value == "":
                return None
            if not value.strip():
                raise serializers.ValidationError(
                    "Password cannot consist solely of whitespace."
                )
            return value

    def validate(self, attrs):
        folder_id = attrs.get("folder_id")
        file_id = attrs.get("file_id")

        if bool(folder_id) == bool(file_id):
            raise serializers.ValidationError(
                "Provide either a folder ID or a file ID, not both."
            )

        return attrs


class VerifyPublicLinkPasswordSerializer(serializers.Serializer):
    password = serializers.CharField(
        required=True,
        allow_blank=False,
        trim_whitespace=False,
        max_length=128,
    )


class UpdateOwnerShareLinkSerializer(serializers.Serializer):
    allow_download = serializers.BooleanField(required=False)
    password = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
        write_only=True,
        max_length=128,
    )
    expires_in = serializers.IntegerField(
        required=False,
        allow_null=True,
        min_value=1,
    )

    def validate_password(self, value):
        if value is None or value == "":
            return None
        if not value.strip():
            raise serializers.ValidationError(
                "Password cannot consist solely of whitespace."
            )
        return value