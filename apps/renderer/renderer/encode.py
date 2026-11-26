"""Streaming encoder with bounded memory and atomic publication of completed files."""

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict
from pathlib import Path

import numpy
import pymunk
import skia

from .audio import write_wav
from .draw import HEIGHT, WIDTH, Painter
from .maps import restore_map
from .pacing import Paced, prepare, probe
from .sim import FPS, Simulation


def probe_video(path):
    result = subprocess.run([
        "ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)
    ], check=True, capture_output=True, text=True)
    return json.loads(result.stdout)


def container_resources():
    """cgroup v2 accounts for both Python and its FFmpeg child when available."""
    values = {}
    for name in ("memory.peak", "memory.max", "cpu.max"):
        path = Path("/sys/fs/cgroup") / name
        try:
            value = path.read_text().strip()
            values[name] = int(value) if value.isdigit() else value
        except OSError:
            pass
    return values


def render_video(map_spec, seed, out: Path, *, max_seconds=40, preview_png=False, threads=2,
                 auto_pace=True, vary=True, replay=None):
    if out.suffix.lower() != ".mp4":
        raise ValueError("Output must have an .mp4 extension")
    for binary in ("ffmpeg", "ffprobe"):
        if shutil.which(binary) is None:
            raise RuntimeError(f"{binary} is required on PATH")
    if threads < 1:
        raise ValueError("threads must be positive")
    out.parent.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    if replay:
        if replay.get("schema_version") != 2:
            raise ValueError("Replay requires a P2 schema_version 2 sidecar")
        runtime = replay.get("runtime", {})
        current = {"python": platform.python_version(), "pymunk": pymunk.version,
                   "skia": skia.__version__, "numpy": numpy.__version__}
        if any(runtime.get(k) != v for k, v in current.items()):
            raise ValueError("Replay requires the original pinned Python and library versions")
        map_spec = restore_map(replay["map"])
        seed = replay["effective_seed"]
        result = probe(map_spec, seed, ring_limit=replay["ring_limit"])
        if not result.in_window:
            raise RuntimeError("Saved simulation no longer satisfies pacing in this runtime")
        paced = Paced(map_spec, replay["seed"], seed, result, replay["forced"], (), 0)
    else:
        paced = prepare(map_spec, seed, auto_pace=auto_pace, vary=vary)
    map_spec, effective_seed = paced.map, paced.effective_seed
    frame_count = paced.frames
    explosion_seconds = paced.probe.explode_tick / 120
    if frame_count / FPS > max_seconds:
        raise RuntimeError(f"Video needs {frame_count / FPS:.2f}s, exceeding --max-seconds")
    probe_seconds = time.perf_counter() - started
    print(f"Probe: {frame_count} frames; explosion {explosion_seconds:.3f}s; "
          f"{probe_seconds:.2f}s elapsed", file=sys.stderr, flush=True)
    expected_hash = paced.probe.position_hash
    sim = Simulation(map_spec, effective_seed, ring_limit=paced.probe.ring_limit)
    painter = Painter(map_spec)
    preview_frame = min(frame_count - 1, int(explosion_seconds * FPS) - 5)
    # A unique sibling file avoids collisions and remains on the same filesystem for os.replace.
    fd, temp_name = tempfile.mkstemp(prefix=out.stem + "-", suffix=".partial", dir=out.parent)
    os.close(fd)
    partial = Path(temp_name)
    muxed = partial.with_suffix(".muxed.partial")
    wav = partial.with_suffix(".wav")
    pixels_digest = hashlib.sha256()
    command = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-filter_threads", "1",
        "-probesize", "32", "-analyzeduration", "0", "-threads", "1",
        "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{WIDTH}x{HEIGHT}", "-r", str(FPS),
        "-i", "pipe:0", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
        "-threads", str(threads), "-maxrate", "8M", "-bufsize", "16M",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-movflags", "+faststart",
        "-f", "mp4", str(partial)
    ]
    try:
        with tempfile.TemporaryFile() as errors:
            process = subprocess.Popen(command, stdin=subprocess.PIPE, stderr=errors)
            try:
                for frame in range(frame_count):
                    sim.frame()
                    if sim.tick == paced.probe.tick and sim.position_hash() != expected_hash:
                        raise RuntimeError("Physics replay diverged from headless probe")
                    pixels = painter.draw(sim)
                    if frame < 100:
                        pixels_digest.update(pixels.data)
                    process.stdin.write(pixels.tobytes())
                    if frame % 150 == 0:
                        print(f"Encoding {frame + 1}/{frame_count}; "
                              f"{time.perf_counter() - started:.1f}s elapsed",
                              file=sys.stderr, flush=True)
                    if preview_png and frame == preview_frame:
                        painter.save_png(out.with_suffix(".png"))
                process.stdin.close()
                process.wait(timeout=60)
            except BaseException:
                process.kill()
                process.wait()
                errors.seek(0)
                error = errors.read().decode(errors="replace")
                if error:
                    print(error)
                raise
            if process.returncode:
                errors.seek(0)
                raise RuntimeError(f"ffmpeg failed: {errors.read().decode(errors='replace')}")
        if replay and sim.position_hash() != replay["position_hash"]:
            raise RuntimeError("Replay differs from saved physics; use the original platform")
        if (replay and replay.get("first_100_frames_sha256") and
                pixels_digest.hexdigest() != replay["first_100_frames_sha256"]):
            raise RuntimeError("Replay differs from saved pixels; use the original runtime")
        write_wav(wav, sim.events, frame_count / FPS, effective_seed)
        with wav.open("rb") as audio_file:
            audio_digest = hashlib.file_digest(audio_file, "sha256").hexdigest()
        if (replay and replay.get("audio_wav_sha256") and
                audio_digest != replay["audio_wav_sha256"]):
            raise RuntimeError("Replay differs from saved audio")
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(partial),
            "-i", str(wav), "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ar", "44100",
            "-ac", "2", "-shortest", "-movflags", "+faststart", "-f", "mp4", str(muxed)
        ], check=True, capture_output=True)
        media = probe_video(muxed)
        video = next(s for s in media["streams"] if s["codec_type"] == "video")
        audio = next((s for s in media["streams"] if s["codec_type"] == "audio"), None)
        if (video["codec_name"] != "h264" or video["pix_fmt"] != "yuv420p"
                or (video["width"], video["height"]) != (WIDTH, HEIGHT)
                or video["r_frame_rate"] != "30/1"
                or int(video["nb_frames"]) != frame_count
                or muxed.stat().st_size > 60_000_000 or audio is None
                or audio["codec_name"] != "aac" or audio["channels"] != 2
                or audio["sample_rate"] != "44100"):
            raise RuntimeError("Encoded video does not meet output requirements")
        os.replace(muxed, out)
    finally:
        partial.unlink(missing_ok=True)
        muxed.unlink(missing_ok=True)
        wav.unlink(missing_ok=True)
    metadata = {
        "schema_version": 2, "map": asdict(map_spec), "seed": paced.requested_seed,
        "effective_seed": effective_seed, "forced": paced.forced,
        "pacing_attempts": paced.attempts,
        "ring_limit": sim.ring_limit, "final_ball_count": len(sim.balls),
        "explode_ms": round(explosion_seconds * 1000),
        "duration_ms": round(frame_count / FPS * 1000),
        "frames": frame_count, "width": WIDTH, "height": HEIGHT, "fps": FPS,
        "size_bytes": out.stat().st_size, "position_hash": sim.position_hash(),
        "probe_seconds": round(probe_seconds, 3),
        "elapsed_seconds": round(time.perf_counter() - started, 3), "encoder_threads": threads,
        "audio": True,
        "audio_event_count": len(sim.events),
        "first_100_frames_sha256": pixels_digest.hexdigest(),
        "audio_wav_sha256": audio_digest,
        "sim_params_json": {"map": asdict(map_spec), "effective_seed": effective_seed,
                            "ring_limit": sim.ring_limit, "forced": paced.forced},
        "container_resources": container_resources(),
        "runtime": {"python": platform.python_version(), "platform": platform.platform(),
                    "pymunk": pymunk.version, "skia": skia.__version__, "numpy": numpy.__version__},
    }
    out.with_suffix(".json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    return metadata
