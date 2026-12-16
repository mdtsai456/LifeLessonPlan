import os
import urllib.request
import uuid

import boto3
import pytest
from botocore.config import Config
from botocore.exceptions import ClientError

from app.storage import BucketStorage

REQUIRED = ["BUCKET_ENDPOINT", "BUCKET_NAME", "BUCKET_ACCESS_KEY_ID", "BUCKET_SECRET_ACCESS_KEY"]


needs_bucket = pytest.mark.skipif(
    any(not os.environ.get(name) for name in REQUIRED),
    reason="測試 Bucket 的環境變數未設定",
)


def test_an_empty_region_counts_as_not_set(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in REQUIRED:
        monkeypatch.setenv(name, "https://bucket.invalid" if name == "BUCKET_ENDPOINT" else "x")
    monkeypatch.setenv("BUCKET_REGION", "")

    assert BucketStorage().client.meta.region_name == "auto"


@needs_bucket
def test_bucket_storage_puts_gets_and_deletes() -> None:
    storage = BucketStorage()
    key = f"ci/{uuid.uuid4()}.txt"

    storage.put(key, b"hello", "text/plain")
    try:
        assert storage.get(key) == b"hello"
        with urllib.request.urlopen(storage.url(key, 60)) as response:
            assert response.read() == b"hello"
        assert [listed for listed, _ in storage.list(key)] == [key]
    finally:
        storage.delete(key)

    with pytest.raises(ClientError):
        storage.get(key)
    storage.delete(key)  # deleting a missing file is not an error


@needs_bucket
def test_upload_presigned_download_and_delete() -> None:
    bucket = os.environ["BUCKET_NAME"]
    client = boto3.client(
        "s3",
        endpoint_url=os.environ["BUCKET_ENDPOINT"],
        aws_access_key_id=os.environ["BUCKET_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["BUCKET_SECRET_ACCESS_KEY"],
        region_name=os.environ.get("BUCKET_REGION") or "auto",
        config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
    )
    key = f"ci/{uuid.uuid4()}.txt"

    client.put_object(Bucket=bucket, Key=key, Body=b"hello")
    try:
        url = client.generate_presigned_url(
            "get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=60
        )
        with urllib.request.urlopen(url) as response:
            assert response.read() == b"hello"
    finally:
        client.delete_object(Bucket=bucket, Key=key)

    assert "Contents" not in client.list_objects_v2(Bucket=bucket, Prefix=key)
