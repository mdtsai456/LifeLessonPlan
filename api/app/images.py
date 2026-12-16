import io
import threading
from dataclasses import dataclass
from typing import cast

from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import CONFIG
from app.errors import ApiError

IMAGES = CONFIG["images"]
ACCEPTED = {"PNG", "JPEG", "WEBP"}
# An upload, a confirmed generation and the generation loop all come through here, each on its
# own thread. Without a limit, enough large images at once would use up the memory.
turns = threading.BoundedSemaphore(IMAGES["max_concurrent"])


@dataclass
class Processed:
    data: bytes
    thumbnail: bytes
    content_type: str
    extension: str


def encode(image: Image.Image, as_png: bool) -> bytes:
    buffer = io.BytesIO()
    if as_png:
        image.save(buffer, "PNG", optimize=True)
    else:
        image.save(buffer, "JPEG", quality=IMAGES["jpeg_quality"])
    return buffer.getvalue()


def process(upload: bytes, always_png: bool = False) -> Processed:
    """Check an uploaded image and re-encode it with its thumbnail.

    Images with any see-through pixel become PNG, the rest JPEG; with always_png, all become
    PNG. The long edge is reduced to the configured maximum. Re-encoding also drops metadata.
    Only a few are processed at a time; the others wait.
    """
    with turns:
        return convert(upload, always_png)


def convert(upload: bytes, always_png: bool) -> Processed:
    try:
        with Image.open(io.BytesIO(upload)) as probe:
            if probe.format not in ACCEPTED:
                raise ApiError(422, "unsupported_file", "只接受 PNG、JPEG 或 WebP 圖片")
            if probe.width * probe.height > IMAGES["max_pixels"]:
                message = f"圖片太大：長 × 寬不能超過 {IMAGES['max_pixels'] // 10_000:,} 萬像素"
                raise ApiError(422, "unsupported_file", message)
            probe.verify()
        # verify() leaves the image unusable, so open it again to read the pixels.
        with Image.open(io.BytesIO(upload)) as opened:
            image = ImageOps.exif_transpose(opened).convert("RGBA")
    except ApiError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise ApiError(422, "unsupported_file", "檔案不是可用的圖片，或內容已損毀") from None

    lowest_alpha, _ = cast(tuple[int, int], image.getchannel("A").getextrema())
    as_png = always_png or lowest_alpha < 255
    if not as_png:
        image = image.convert("RGB")
    limit = IMAGES["max_long_edge"]
    image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    thumbnail = image.copy()
    thumbnail.thumbnail((IMAGES["thumbnail_size"],) * 2, Image.Resampling.LANCZOS)
    return Processed(
        data=encode(image, as_png),
        thumbnail=encode(thumbnail, as_png),
        content_type="image/png" if as_png else "image/jpeg",
        extension="png" if as_png else "jpg",
    )
