from __future__ import annotations

from typing import BinaryIO
from uuid import uuid4
import re

from django.conf import settings

from botocore.exceptions import ClientError

from api.s3 import get_s3_client


class StorageError(Exception):
    """Base exception for application storage errors."""


class ObjectNotFoundError(StorageError):
    """Raised when the requested object does not exist."""


def get_bucket_name() -> str:
    return settings.AWS_STORAGE_BUCKET_NAME


def generate_object_key(
    *,
    prefix: str,
    extension: str = "",
) -> str:
    """
    Generate a unique object key.

    Example:
        users/42/profile-pictures/uuid.webp
    """

    prefix = prefix.strip("/")

    if not prefix:
        raise ValueError("Object key prefix cannot be empty.")

    if extension:
        extension = extension.lower()

        if not re.fullmatch(r"\.[a-z0-9]{1,10}", extension):
            raise ValueError("Invalid file extension.")

    return f"{prefix}/{uuid4().hex}{extension}"


def upload_fileobj(
    file_obj: BinaryIO,
    *,
    object_key: str,
    content_type: str,
    cache_control: str | None = None,
    metadata: dict[str, str] | None = None,
) -> dict:
    """
    Upload a file-like object to RustFS.

    Returns the object's key and response information.
    """

    if not object_key:
        raise ValueError("Object key cannot be empty.")

    if not content_type:
        raise ValueError("Content type cannot be empty.")

    client = get_s3_client()

    extra_args = {
        "ContentType": content_type,
    }

    if cache_control:
        extra_args["CacheControl"] = cache_control

    if metadata:
        extra_args["Metadata"] = metadata

    file_obj.seek(0)

    try:
        response = client.upload_fileobj(
            file_obj,
            get_bucket_name(),
            object_key,
            ExtraArgs=extra_args,
        )

        return {
            "key": object_key,
            "response": response,
        }

    except ClientError as exc:
        raise StorageError(
            "Failed to upload object to storage."
        ) from exc


def generate_download_url(
    object_key: str,
    *,
    expires_in: int = 300,
    download_filename: str | None = None,
) -> str:
    """
    Generate a temporary URL for downloading an object.
    """

    client = get_s3_client(
        endpoint_url=settings.AWS_S3_PUBLIC_ENDPOINT_URL
    )

    params = {
        "Bucket": get_bucket_name(),
        "Key": object_key,
    }

    if download_filename:
        params["ResponseContentDisposition"] = (
            f'attachment; filename="{download_filename}"'
        )

    try:
        return client.generate_presigned_url(
            "get_object",
            Params=params,
            ExpiresIn=expires_in,
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to generate download URL."
        ) from exc


def generate_upload_url(
    object_key: str,
    *,
    content_type: str,
    expires_in: int = 300,
) -> str:
    """
    Generate a temporary URL for uploading an object.
    """

    client = get_s3_client(
        endpoint_url=settings.AWS_S3_PUBLIC_ENDPOINT_URL
    )

    try:
        return client.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": get_bucket_name(),
                "Key": object_key,
                "ContentType": content_type,
            },
            ExpiresIn=expires_in,
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to generate upload URL."
        ) from exc


def get_object_metadata(object_key: str) -> dict:
    """
    Retrieve object metadata without downloading its contents.
    """

    client = get_s3_client()

    try:
        return client.head_object(
            Bucket=get_bucket_name(),
            Key=object_key,
        )

    except ClientError as exc:
        error_code = exc.response.get(
            "Error", {}
        ).get("Code")

        if error_code in {"404", "NoSuchKey", "NotFound"}:
            raise ObjectNotFoundError(
                "Object does not exist."
            ) from exc

        raise StorageError(
            "Failed to retrieve object metadata."
        ) from exc


def delete_object(object_key: str) -> None:
    """
    Delete an object from RustFS.
    """

    client = get_s3_client()

    try:
        client.delete_object(
            Bucket=get_bucket_name(),
            Key=object_key,
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to delete object."
        ) from exc


def copy_object(
    source_key: str,
    destination_key: str,
) -> None:
    """
    Copy an object within the same bucket.
    """

    client = get_s3_client()

    try:
        client.copy_object(
            Bucket=get_bucket_name(),
            CopySource={
                "Bucket": get_bucket_name(),
                "Key": source_key,
            },
            Key=destination_key,
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to copy object."
        ) from exc


# --------------------------------------------------
# Multipart upload operations
# --------------------------------------------------

def create_multipart_upload(
    object_key: str,
    *,
    content_type: str,
) -> str:
    client = get_s3_client()

    try:
        response = client.create_multipart_upload(
            Bucket=get_bucket_name(),
            Key=object_key,
            ContentType=content_type,
        )

        return response["UploadId"]

    except ClientError as exc:
        raise StorageError(
            "Failed to create multipart upload."
        ) from exc


def generate_part_upload_url(
    *,
    object_key: str,
    upload_id: str,
    part_number: int,
    expires_in: int = 3600,
) -> str:
    client = get_s3_client(
        endpoint_url=settings.AWS_S3_PUBLIC_ENDPOINT_URL
    )

    try:
        return client.generate_presigned_url(
            "upload_part",
            Params={
                "Bucket": get_bucket_name(),
                "Key": object_key,
                "UploadId": upload_id,
                "PartNumber": part_number,
            },
            ExpiresIn=expires_in,
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to generate multipart URL."
        ) from exc


def complete_multipart_upload(
    *,
    object_key: str,
    upload_id: str,
    parts: list[dict],
) -> dict:
    client = get_s3_client()

    try:
        return client.complete_multipart_upload(
            Bucket=get_bucket_name(),
            Key=object_key,
            UploadId=upload_id,
            MultipartUpload={
                "Parts": parts,
            },
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to complete multipart upload."
        ) from exc


def abort_multipart_upload(
    *,
    object_key: str,
    upload_id: str,
) -> None:
    client = get_s3_client()

    try:
        client.abort_multipart_upload(
            Bucket=get_bucket_name(),
            Key=object_key,
            UploadId=upload_id,
        )

    except ClientError as exc:
        raise StorageError(
            "Failed to abort multipart upload."
        ) from exc
