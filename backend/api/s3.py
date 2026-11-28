import boto3

from botocore.config import Config
from django.conf import settings


def get_s3_client(endpoint_url=None):
    return boto3.client(
        "s3",
        endpoint_url= endpoint_url or settings.AWS_S3_ENDPOINT_URL,
        region_name=settings.AWS_S3_REGION_NAME,
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        config=Config(
            signature_version="s3v4",
            s3={
                "addressing_style": "path",
            },
        ),
    )
