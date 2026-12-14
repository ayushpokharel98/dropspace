from rest_framework import serializers
from drive.models import FileObject, Folder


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
