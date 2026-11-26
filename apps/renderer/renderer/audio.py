"""Seeded stereo synthesis from simulation events; no external samples."""

import math
import wave
from pathlib import Path

import numpy as np

SAMPLE_RATE = 44100
PENTATONIC = (0, 2, 4, 7, 9, 12, 14)


def synthesize(events, duration_s, seed):
    rng = np.random.default_rng(seed % (2**64))
    samples = int(round(duration_s * SAMPLE_RATE))
    track = np.zeros((samples, 2), dtype=np.float32)
    counts = {}
    for tick, kind, colour, x, _ in events:
        if kind == "pop":
            window = tick // 12
            counts[window] = counts.get(window, 0) + 1
    used = {}
    for tick, kind, colour, x, _ in events:
        start = int(round(tick / 120 * SAMPLE_RATE))
        if start >= samples:
            continue
        if kind == "pop":
            window = tick // 12
            used[window] = used.get(window, 0) + 1
            if used[window] > 12:
                continue
            duration = rng.uniform(0.04, 0.06)
            size = min(round(duration * SAMPLE_RATE), samples - start)
            t = np.arange(size) / SAMPLE_RATE
            freq = 440 * 2 ** (PENTATONIC[colour % 7] / 12)
            signal = np.sin(math.tau * freq * t) * np.exp(-t / 0.012)
            signal *= np.minimum(1, t / 0.002)  # short attack avoids clicks
            signal *= 0.22 / math.sqrt(min(12, counts[window]))
        else:
            size = min(round(1.2 * SAMPLE_RATE), samples - start)
            t = np.arange(size) / SAMPLE_RATE
            # Integrated downward sine sweep plus a decaying seeded noise burst.
            phase = math.tau * (95 * t - 25 * t * t)
            signal = 0.52 * np.sin(phase) * np.exp(-t / 0.42)
            signal += rng.normal(0, 0.18, size) * np.exp(-t / 0.16)
            signal *= np.minimum(1, t / 0.004)
        pan = min(1, max(0, x / 1080))
        track[start:start + size, 0] += signal * math.cos(pan * math.pi / 2)
        track[start:start + size, 1] += signal * math.sin(pan * math.pi / 2)
    peak = float(np.max(np.abs(track))) if samples else 0
    if peak > 0.9:
        track *= 0.9 / peak
    fade = min(round(0.05 * SAMPLE_RATE), samples)
    if fade:
        track[-fade:] *= np.linspace(1, 0, fade, dtype=np.float32)[:, None]
    return track


def write_wav(path: Path, events, duration_s, seed):
    track = synthesize(events, duration_s, seed ^ 0xA0D10)
    pcm = np.rint(track * 32767).astype("<i2")
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(2)
        audio.setsampwidth(2)
        audio.setframerate(SAMPLE_RATE)
        audio.writeframes(pcm.tobytes())
