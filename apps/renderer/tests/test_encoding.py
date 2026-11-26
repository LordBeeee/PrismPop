import pytest

from renderer.encode import render_video
from renderer.maps import load_map


@pytest.mark.parametrize("filename", ["video.json", "video.png", "video"])
def test_output_cannot_overwrite_its_metadata_or_preview(tmp_path, filename):
    path = tmp_path / filename
    path.write_bytes(b"existing content")
    with pytest.raises(ValueError, match="mp4 extension"):
        render_video(load_map("wedge"), 42, path)
    assert path.read_bytes() == b"existing content"
