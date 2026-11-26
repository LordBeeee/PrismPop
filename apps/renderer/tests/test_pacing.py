import pytest

from renderer import pacing
from renderer.maps import load_map
from renderer.pacing import Probe, prepare


def result(seed, seconds=None, count=1100):
    tick = round(seconds * 120) if seconds is not None else None
    return Probe(seed, tick, tick or 4320, count, 1327, count if tick is None else None, "hash")


def test_seed_search_accepts_first_valid_attempt(monkeypatch):
    called = []

    def fake(m, seed, **kwargs):
        called.append(seed)
        return result(seed, 20 if len(called) == 1 else 30)

    monkeypatch.setattr(pacing, "probe", fake)
    p = prepare(load_map("wedge"), 42)
    assert called == [42, 42 + 7919]
    assert p.effective_seed == called[-1]
    assert len(p.attempts) == 2 and not p.forced


def test_cooldown_adjustment_is_recorded_for_replay(monkeypatch):
    def fake(m, seed, **kwargs):
        return result(seed, 30 if m.rules.pop_cooldown_s > 1 else 20)

    monkeypatch.setattr(pacing, "probe", fake)
    p = prepare(load_map("wedge"), 42, vary=False)
    assert len(p.attempts) == 7
    assert p.map.rules.pop_cooldown_s == 1.25
    assert p.effective_seed == 42 + 7919 * 6


def test_forced_fallback_preserves_1000_to_1500_limit(monkeypatch):
    def fake(m, seed, ring_limit=None, **kwargs):
        if ring_limit:
            return Probe(seed, 32 * 120 + 12, 32 * 120 + 12, ring_limit + 1,
                         ring_limit, ring_limit, "hash")
        return result(seed)

    monkeypatch.setattr(pacing, "probe", fake)
    p = prepare(load_map("wedge"), 42, vary=False)
    assert p.forced and p.probe.ring_limit == 1100
    assert p.probe.in_window


def test_stalled_map_cannot_fake_a_low_ball_explosion(monkeypatch):
    monkeypatch.setattr(pacing, "probe", lambda m, seed, **kwargs: result(seed, count=40))
    with pytest.raises(RuntimeError, match="after 9 probes"):
        prepare(load_map("wedge"), 42)


def test_auto_pace_off_does_not_change_seed_or_rules(monkeypatch):
    monkeypatch.setattr(pacing, "probe", lambda m, seed, **kwargs: result(seed, 20))
    with pytest.raises(RuntimeError, match="Unpaced"):
        prepare(load_map("wedge"), 42, auto_pace=False)
