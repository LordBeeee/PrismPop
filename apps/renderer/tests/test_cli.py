import json

from renderer.cli import main


def test_list_maps(capsys):
    assert main(["list-maps"]) == 0
    assert "wedge_bowl" in capsys.readouterr().out


def test_headless_is_json_and_does_not_create_video(tmp_path, capsys):
    out = tmp_path / "unused.mp4"
    assert main(["render", "--headless-only", "--max-seconds", "0.1",
                 "--out", str(out)]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["finished"] is False
    assert result["duration_s"] == 0.1
    assert not out.exists()


def test_invalid_map_returns_error(capsys):
    assert main(["render", "--map", "missing"]) == 1
    assert "Unknown map" in capsys.readouterr().err


def test_invalid_duration_returns_error(capsys):
    assert main(["render", "--max-seconds", "0"]) == 1
    assert "max-seconds" in capsys.readouterr().err
