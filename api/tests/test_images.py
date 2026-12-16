"""Only so many images are decoded at once, whoever asks."""

import threading
import time

import pytest
from PIL import Image, ImageOps

from app import images
from app.errors import ApiError
from tests.test_materials import png


def test_no_more_than_two_images_are_processed_at_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """A decoded image takes memory for every pixel, so a crowd of uploads waits its turn."""
    transpose = ImageOps.exif_transpose
    counting = threading.Lock()
    inside = 0
    most = 0

    def watched(image: Image.Image) -> Image.Image:
        nonlocal inside, most
        with counting:
            inside += 1
            most = max(most, inside)
        time.sleep(0.05)
        with counting:
            inside -= 1
        return transpose(image)

    monkeypatch.setattr(ImageOps, "exif_transpose", watched)
    picture = png()
    threads = [threading.Thread(target=images.process, args=(picture,)) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert most == images.IMAGES["max_concurrent"] == 2


def test_a_refused_image_does_not_keep_its_place() -> None:
    for _ in range(3):
        with pytest.raises(ApiError):
            images.process(b"not an image")

    assert images.process(png()).extension == "jpg"
