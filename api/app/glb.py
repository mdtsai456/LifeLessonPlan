"""Reads what the asset specification limits from a GLB file: triangles and texture sizes."""

import io
import json
import struct
from dataclasses import dataclass

from PIL import Image

from app.config import CONFIG

LIMITS = CONFIG["models"]
TRIANGLES = 4  # the glTF primitive mode, and the default when none is given


@dataclass
class Measurements:
    size_bytes: int
    triangles: int
    texture_long_edge: int

    def problems(self) -> list[str]:
        """What exceeds the asset specification, in words a teacher can read."""
        found = []
        if self.size_bytes > LIMITS["max_bytes"]:
            megabytes = self.size_bytes / 1024 / 1024
            found.append(f"檔案 {megabytes:.1f} MB，超過 {LIMITS['max_bytes'] // 1048576} MB")
        if self.triangles > LIMITS["max_triangles"]:
            found.append(f"{self.triangles} 個三角面，超過 {LIMITS['max_triangles']} 個")
        if self.texture_long_edge > LIMITS["max_texture_long_edge"]:
            limit = LIMITS["max_texture_long_edge"]
            found.append(f"貼圖長邊 {self.texture_long_edge} 像素，超過 {limit} 像素")
        return found


def measure(data: bytes) -> Measurements:
    """Raises ValueError when the data is not a GLB file this function can read."""
    try:
        magic, version, _ = struct.unpack_from("<4sII", data, 0)
        if magic != b"glTF" or version != 2:
            raise ValueError("not a version 2 GLB file")
        chunks: dict[bytes, bytes] = {}
        offset = 12
        while offset < len(data):
            length, kind = struct.unpack_from("<I4s", data, offset)
            chunks[kind] = data[offset + 8 : offset + 8 + length]
            offset += 8 + length
        document = json.loads(chunks[b"JSON"])
        accessors = document.get("accessors", [])
        triangles = 0
        for mesh in document.get("meshes", []):
            for primitive in mesh["primitives"]:
                if primitive.get("mode", TRIANGLES) != TRIANGLES:
                    continue
                if "indices" in primitive:
                    count = accessors[primitive["indices"]]["count"]
                else:
                    count = accessors[primitive["attributes"]["POSITION"]]["count"]
                triangles += count // 3

        long_edge = 0
        binary = chunks.get(b"BIN\x00", b"")
        for image in document.get("images", []):
            view = document["bufferViews"][image["bufferView"]]
            start = view.get("byteOffset", 0)
            with Image.open(io.BytesIO(binary[start : start + view["byteLength"]])) as texture:
                long_edge = max(long_edge, *texture.size)
    except (
        KeyError,
        IndexError,
        TypeError,
        AttributeError,  # an object where the specification has a list, or the other way round
        struct.error,
        OSError,
        SyntaxError,  # how Pillow reports some broken pictures
        Image.DecompressionBombError,
        json.JSONDecodeError,
    ) as error:
        raise ValueError(f"unreadable GLB file: {error!r}") from None
    return Measurements(len(data), triangles, long_edge)
