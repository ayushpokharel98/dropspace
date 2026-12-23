from __future__ import annotations

from typing import BinaryIO
from urllib.parse import quote
from uuid import uuid4
import logging
import re

from botocore.exceptions import ClientError
from django.conf import settings

from api.s3 import get_s3_client

logger = logging.getLogger(__name__)
_BUCKET_READY = False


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
    """Upload a file-like object to RustFS."""
    if not object_key:
        raise ValueError("Object key cannot be empty.")
    if not content_type:
        raise ValueError("Content type cannot be empty.")

    client = get_s3_client()
    extra_args: dict = {"ContentType": content_type}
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
        return {"key": object_key, "response": response}
    except ClientError as exc:
        raise StorageError("Failed to upload object to storage.") from exc


def sanitize_disposition_filename(filename: str) -> tuple[str, str]:
    """
    Return (ascii_fallback, utf8_percent_encoded) safe for Content-Disposition.
    Strips control characters, quotes, and path separators.
    """
    cleaned = re.sub(r'[\x00-\x1f\x7f"\\/]+', "_", filename).strip()
    if not cleaned:
        cleaned = "download"
    ascii_fallback = cleaned.encode("ascii", "ignore").decode("ascii").strip() or "download"
    ascii_fallback = ascii_fallback.replace('"', "_")
    utf8_encoded = quote(cleaned, safe="")
    return ascii_fallback, utf8_encoded


def ensure_bucket_ready() -> None:
    """
    Ensure the configured bucket exists and apply CORS rules derived from
    configured origins (no hardcoded localhost origins in production).
    """
    global _BUCKET_READY
    if _BUCKET_READY:
        return

    client = get_s3_client()
    bucket = get_bucket_name()

    try:
        client.head_bucket(Bucket=bucket)
    except ClientError as exc:
        code = str(exc.response.get("Error", {}).get("Code", ""))
        if code in {"404", "NoSuchBucket", "NotFound"}:
            try:
                client.create_bucket(Bucket=bucket)
            except ClientError as create_exc:
                logger.warning("Could not auto-create bucket %s: %s", bucket, create_exc)
        else:
            logger.warning("head_bucket check failed for %s: %s", bucket, exc)

    configured_origins = list(getattr(settings, "CORS_ALLOWED_ORIGINS", []) or [])
    frontend_url = (getattr(settings, "FRONTEND_URL", "") or "").rstrip("/")
    if frontend_url:
        configured_origins.append(frontend_url)
    allowed_origins = list(dict.fromkeys(o.rstrip("/") for o in configured_origins if o))

    if allowed_origins:
        try:
            client.put_bucket_cors(
                Bucket=bucket,
                CORSConfiguration={
                    "CORSRules": [
                        {
                            "AllowedHeaders": ["*"],
                            "AllowedMethods": ["GET", "PUT", "POST", "HEAD", "DELETE"],
                            "AllowedOrigins": allowed_origins,
                            "ExposeHeaders": [
                                "ETag",
                                "etag",
                                "Content-Length",
                                "Content-Type",
                                "Accept-Ranges",
                                "Content-Range",
                            ],
                            "MaxAgeSeconds": 3600,
                        }
                    ]
                },
            )
        except ClientError as exc:
            logger.debug("put_bucket_cors skipped/unsupported on storage backend: %s", exc)

    _BUCKET_READY = True


def generate_download_url(
    object_key: str,
    *,
    expires_in: int = 300,
    download_filename: str | None = None,
    inline: bool = False,
    response_content_type: str | None = None,
) -> str:
    """Generate a temporary presigned GET URL for downloading or previewing an object."""
    client = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_ENDPOINT_URL)

    params: dict = {
        "Bucket": get_bucket_name(),
        "Key": object_key,
    }
    if download_filename:
        disposition_type = "inline" if inline else "attachment"
        ascii_name, utf8_name = sanitize_disposition_filename(download_filename)
        params["ResponseContentDisposition"] = (
            f'{disposition_type}; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}'
        )
    if response_content_type:
        params["ResponseContentType"] = response_content_type

    try:
        return client.generate_presigned_url(
            "get_object",
            Params=params,
            ExpiresIn=expires_in,
        )
    except ClientError as exc:
        raise StorageError("Failed to generate download URL.") from exc


def generate_upload_url(
    object_key: str,
    *,
    content_type: str,
    content_length: int | None = None,
    expires_in: int = 900,
) -> str:
    """
    Generate a temporary presigned PUT URL for uploading an object.
    When content_length is provided, it is included in SigV4 signed params
    so object storage enforces the declared file size.
    """
    client = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_ENDPOINT_URL)
    params: dict = {
        "Bucket": get_bucket_name(),
        "Key": object_key,
        "ContentType": content_type,
    }
    if content_length is not None:
        params["ContentLength"] = int(content_length)

    try:
        return client.generate_presigned_url(
            "put_object",
            Params=params,
            ExpiresIn=expires_in,
        )
    except ClientError as exc:
        raise StorageError("Failed to generate upload URL.") from exc


def get_object_metadata(object_key: str) -> dict:
    """Retrieve object metadata without downloading its contents."""
    client = get_s3_client()
    try:
        return client.head_object(Bucket=get_bucket_name(), Key=object_key)
    except ClientError as exc:
        error_code = exc.response.get("Error", {}).get("Code")
        if error_code in {"404", "NoSuchKey", "NotFound"}:
            raise ObjectNotFoundError("Object does not exist.") from exc
        raise StorageError("Failed to retrieve object metadata.") from exc


def get_object_body(object_key: str):
    """
    Open and return the streaming body for an object stored in RustFS/S3.
    Caller is responsible for closing the returned stream.
    """
    client = get_s3_client()
    try:
        response = client.get_object(Bucket=get_bucket_name(), Key=object_key)
        return response["Body"]
    except ClientError as exc:
        error_code = exc.response.get("Error", {}).get("Code")
        if error_code in {"404", "NoSuchKey", "NotFound"}:
            raise ObjectNotFoundError("Object does not exist.") from exc
        raise StorageError("Failed to retrieve object.") from exc


def delete_object(object_key: str) -> None:
    """Delete an object from RustFS (idempotent for missing keys)."""
    client = get_s3_client()
    try:
        client.delete_object(Bucket=get_bucket_name(), Key=object_key)
    except ClientError as exc:
        error_code = str(exc.response.get("Error", {}).get("Code", ""))
        if error_code in {"404", "NoSuchKey", "NotFound"}:
            return
        raise StorageError("Failed to delete object.") from exc


def copy_object(
    source_key: str,
    destination_key: str,
) -> None:
    """Copy an object within the same bucket."""
    client = get_s3_client()
    try:
        client.copy_object(
            Bucket=get_bucket_name(),
            CopySource={"Bucket": get_bucket_name(), "Key": source_key},
            Key=destination_key,
        )
    except ClientError as exc:
        raise StorageError("Failed to copy object.") from exc


def list_bucket_objects(*, prefix: str = ""):
    """Yield object metadata dicts {Key, Size, LastModified} from the bucket."""
    client = get_s3_client()
    bucket = get_bucket_name()
    continuation_token: str | None = None

    try:
        while True:
            kwargs: dict = {"Bucket": bucket, "MaxKeys": 1000}
            if prefix:
                kwargs["Prefix"] = prefix
            if continuation_token:
                kwargs["ContinuationToken"] = continuation_token
            response = client.list_objects_v2(**kwargs)
            for item in response.get("Contents", []) or []:
                yield item
            if not response.get("IsTruncated"):
                break
            continuation_token = response.get("NextContinuationToken")
            if not continuation_token:
                break
    except ClientError as exc:
        raise StorageError("Failed to list bucket objects.") from exc


def list_multipart_uploads(*, prefix: str = ""):
    """Yield active multipart upload dicts {Key, UploadId, Initiated}."""
    client = get_s3_client()
    bucket = get_bucket_name()
    key_marker: str | None = None
    upload_id_marker: str | None = None

    try:
        while True:
            kwargs: dict = {"Bucket": bucket, "MaxUploads": 1000}
            if prefix:
                kwargs["Prefix"] = prefix
            if key_marker:
                kwargs["KeyMarker"] = key_marker
            if upload_id_marker:
                kwargs["UploadIdMarker"] = upload_id_marker
            response = client.list_multipart_uploads(**kwargs)
            for item in response.get("Uploads", []) or []:
                yield item
            if not response.get("IsTruncated"):
                break
            key_marker = response.get("NextKeyMarker")
            upload_id_marker = response.get("NextUploadIdMarker")
            if not key_marker:
                break
    except ClientError as exc:
        raise StorageError("Failed to list multipart uploads.") from exc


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
        raise StorageError("Failed to create multipart upload.") from exc


def generate_part_upload_url(
    *,
    object_key: str,
    upload_id: str,
    part_number: int,
    content_length: int | None = None,
    expires_in: int = 3600,
) -> str:
    client = get_s3_client(endpoint_url=settings.AWS_S3_PUBLIC_ENDPOINT_URL)
    params: dict = {
        "Bucket": get_bucket_name(),
        "Key": object_key,
        "UploadId": upload_id,
        "PartNumber": part_number,
    }
    if content_length is not None:
        params["ContentLength"] = int(content_length)

    try:
        return client.generate_presigned_url(
            "upload_part",
            Params=params,
            ExpiresIn=expires_in,
        )
    except ClientError as exc:
        raise StorageError("Failed to generate multipart URL.") from exc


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
            MultipartUpload={"Parts": parts},
        )
    except ClientError as exc:
        raise StorageError("Failed to complete multipart upload.") from exc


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
        error_code = str(exc.response.get("Error", {}).get("Code", ""))
        if error_code in {"404", "NoSuchUpload", "NotFound"}:
            return
        raise StorageError("Failed to abort multipart upload.") from exc


def list_uploaded_parts(
    *,
    object_key: str,
    upload_id: str,
) -> list[dict]:
    """
    Return all already-uploaded parts for an active multipart upload,
    ordered by PartNumber: [{"PartNumber": int, "ETag": str, "Size": int}, ...]
    """
    client = get_s3_client()
    bucket = get_bucket_name()
    parts: list[dict] = []
    part_number_marker: int | None = None

    try:
        while True:
            kwargs: dict = {
                "Bucket": bucket,
                "Key": object_key,
                "UploadId": upload_id,
                "MaxParts": 1000,
            }
            if part_number_marker is not None:
                kwargs["PartNumberMarker"] = part_number_marker

            response = client.list_parts(**kwargs)
            for item in response.get("Parts", []) or []:
                parts.append(
                    {
                        "PartNumber": int(item["PartNumber"]),
                        "ETag": item["ETag"],
                        "Size": int(item.get("Size", 0)),
                    }
                )

            if not response.get("IsTruncated"):
                break
            next_marker = response.get("NextPartNumberMarker")
            if next_marker is None:
                break
            part_number_marker = int(next_marker)

        parts.sort(key=lambda p: p["PartNumber"])
        return parts
    except ClientError as exc:
        error_code = str(exc.response.get("Error", {}).get("Code", ""))
        if error_code in {"404", "NoSuchUpload", "NotFound"}:
            raise ObjectNotFoundError("Multipart upload does not exist.") from exc
        raise StorageError("Failed to list uploaded parts.") from exc
