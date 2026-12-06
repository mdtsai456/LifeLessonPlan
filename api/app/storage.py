"""Where material files live: the S3-compatible Bucket, or a folder when no Bucket is configured."""

import os
from pathlib import Path
from typing import Protocol

import boto3
from botocore.config import Config


class Storage(Protocol):
    def put(self, key: str, data: bytes, content_type: str) -> None: ...
    def get(self, key: str) -> bytes: ...
    def delete(self, key: str) -> None: ...
    def url(self, key: str, seconds: int) -> str:
        """A link that downloads the file without credentials, valid for `seconds`."""
        ...


class BucketStorage:
    def __init__(self) -> None:
        self.bucket = os.environ["BUCKET_NAME"]
        self.client = boto3.client(
            "s3",
            endpoint_url=os.environ["BUCKET_ENDPOINT"],
            aws_access_key_id=os.environ["BUCKET_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["BUCKET_SECRET_ACCESS_KEY"],
            region_name=os.environ.get("BUCKET_REGION", "auto"),
            config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
        )

    def put(self, key: str, data: bytes, content_type: str) -> None:
        self.client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type)

    def get(self, key: str) -> bytes:
        body: bytes = self.client.get_object(Bucket=self.bucket, Key=key)["Body"].read()
        return body

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def url(self, key: str, seconds: int) -> str:
        url: str = self.client.generate_presigned_url(
            "get_object", Params={"Bucket": self.bucket, "Key": key}, ExpiresIn=seconds
        )
        return url


class FolderStorage:
    """For local development and tests."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def put(self, key: str, data: bytes, content_type: str) -> None:
        path = self.root / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def get(self, key: str) -> bytes:
        return (self.root / key).read_bytes()

    def delete(self, key: str) -> None:
        (self.root / key).unlink(missing_ok=True)

    def url(self, key: str, seconds: int) -> str:
        return (self.root / key).resolve().as_uri()


def make_storage() -> Storage:
    if os.environ.get("BUCKET_NAME"):
        return BucketStorage()
    return FolderStorage(Path(os.environ.get("STORAGE_PATH", "storage")))
