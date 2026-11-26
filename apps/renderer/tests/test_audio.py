import hashlib
import wave

import numpy as np

from renderer.audio import SAMPLE_RATE, synthesize, write_wav


def test_audio_has_exact_stereo_duration_and_seeded_noise():
    events = [(12, "pop", 0, 540, 980), (24, "explode", 1328, 540, 980)]
    a = synthesize(events, 2, 42)
    b = synthesize(events, 2, 42)
    assert a.shape == (2 * SAMPLE_RATE, 2)
    assert a.dtype == np.float32
    assert hashlib.sha256(a.data).digest() == hashlib.sha256(b.data).digest()
    assert not np.array_equal(a, synthesize(events, 2, 43))
    assert np.max(np.abs(a)) <= 0.901
    assert np.all(a[:round(0.1 * SAMPLE_RATE)] == 0)
    assert np.max(np.abs(a[round(0.2 * SAMPLE_RATE):])) > 0.1


def test_dense_pop_audio_is_capped_and_panned():
    events = [(0, "pop", 1, 0, 980)] * 12
    a = synthesize(events, 0.2, 42)
    b = synthesize(events + [events[0]], 0.2, 42)
    assert np.array_equal(a, b)
    assert np.max(np.abs(a[:, 0])) > 0
    assert np.all(a[:, 1] == 0)


def test_wav_is_44100hz_stereo_pcm(tmp_path):
    path = tmp_path / "sound.wav"
    write_wav(path, [(0, "pop", 6, 540, 980)], 0.5, 42)
    with wave.open(str(path), "rb") as stream:
        assert stream.getnchannels() == 2
        assert stream.getsampwidth() == 2
        assert stream.getframerate() == SAMPLE_RATE
        assert stream.getnframes() == SAMPLE_RATE // 2
