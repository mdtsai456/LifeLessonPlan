"""Where material files live: the S3-compatible Bucket, or a folder when no Bucket is configured."""

import os
from collections.abc import Iterator
from datetime import UTC, datetime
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

    def list(self, prefix: str) -> Iterator[tuple[str, datetime]]:
        """Every key under `prefix` with the UTC time (no tzinfo) it was last written."""
        ...


class BucketStorage:
    def __init__(self, variables: str = "BUCKET") -> None:
        """`variables` is the prefix of the environment variables that describe the Bucket."""
        self.bucket = os.environ[f"{variables}_NAME"]
        self.client = boto3.client(
            "s3",
            endpoint_url=os.environ[f"{variables}_ENDPOINT"],
            aws_access_key_id=os.environ[f"{variables}_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ[f"{variables}_SECRET_ACCESS_KEY"],
            # `or`: a variable that is set but left empty counts as not set.
            region_name=os.environ.get(f"{variables}_REGION") or "auto",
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

    def list(self, prefix: str) -> Iterator[tuple[str, datetime]]:
        pages = self.client.get_paginator("list_objects_v2").paginate(
            Bucket=self.bucket, Prefix=prefix
        )
        for page in pages:
            for item in page.get("Contents", []):
                yield item["Key"], item["LastModified"].astimezone(UTC).replace(tzinfo=None)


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

    def list(self, prefix: str) -> Iterator[tuple[str, datetime]]:
        for path in sorted(self.root.rglob("*")):
            key = path.relative_to(self.root).as_posix()
            if path.is_file() and key.startswith(prefix):
                modified = datetime.fromtimestamp(path.stat().st_mtime, UTC)
                yield key, modified.replace(tzinfo=None)


def make_backup_storage() -> Storage | None:
    """The Bucket that backups go to, or None when it is not configured."""
    if os.environ.get("BACKUP_BUCKET_NAME"):
        return BucketStorage("BACKUP_BUCKET")
    return None


def make_storage() -> Storage:
    if os.environ.get("BUCKET_NAME"):
        return BucketStorage()
    return FolderStorage(Path(os.environ.get("STORAGE_PATH", "storage")))
