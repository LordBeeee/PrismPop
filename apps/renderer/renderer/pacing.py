"""Deterministic bounded search for a real 26–36 second ring explosion."""

import math
import time
from dataclasses import asdict, dataclass, replace

from .maps import Map, variant
from .sim import FPS, Simulation


@dataclass(frozen=True)
class Probe:
    seed: int
    explode_tick: int | None
    tick: int
    ball_count: int
    ring_limit: int
    count_at_32: int | None
    position_hash: str

    @property
    def in_window(self):
        return self.explode_tick is not None and 26 <= self.explode_tick / 120 <= 36


@dataclass(frozen=True)
class Paced:
    map: Map
    requested_seed: int
    effective_seed: int
    probe: Probe
    forced: bool
    attempts: tuple
    elapsed_seconds: float

    @property
    def frames(self):
        return max(30 * FPS, math.ceil((self.probe.explode_tick + 420) / 4))


def probe(m: Map, seed: int, *, max_seconds=36, ring_limit=None) -> Probe:
    sim = Simulation(m, seed, ring_limit=ring_limit)
    at_32 = None
    for _ in range(round(max_seconds * FPS)):
        sim.frame()
        if sim.tick == 32 * 120:
            at_32 = len(sim.balls)
        if sim.explode_tick is not None:
            break
    return Probe(seed, sim.explode_tick, sim.tick, len(sim.balls), sim.ring_limit,
                 at_32, sim.position_hash())


def prepare(m: Map, seed: int, *, auto_pace=True, vary=True) -> Paced:
    started = time.perf_counter()
    m = variant(m, seed) if vary else m
    attempts, candidates = [], []

    def attempt(candidate, effective_seed, ring_limit=None):
        result = probe(candidate, effective_seed, ring_limit=ring_limit)
        attempts.append({**asdict(result), "cooldown_s": candidate.rules.pop_cooldown_s})
        candidates.append((candidate, result))
        return result

    def finish(candidate, result, forced=False):
        return Paced(candidate, seed, result.seed, result, forced, tuple(attempts),
                     round(time.perf_counter() - started, 3))

    for k in range(6 if auto_pace else 1):
        result = attempt(m, seed + 7919 * k)
        if result.in_window:
            return finish(m, result)
        if not auto_pace:
            raise RuntimeError("Unpaced seed did not explode in 26–36 seconds")

    def distance(item):
        tick = item[1].explode_tick
        return abs(tick / 120 - 31) if tick is not None else 100

    best_map, best = min(candidates, key=distance)
    factor = 0.8 if best.explode_tick is None or best.explode_tick / 120 > 36 else 1.25
    adjusted = replace(best_map, rules=replace(best_map.rules,
                       pop_cooldown_s=best_map.rules.pop_cooldown_s * factor))
    for k in range(6, 9):
        result = attempt(adjusted, seed + 7919 * k)
        if result.in_window:
            return finish(adjusted, result)

    # Keep the invariant 1000 <= limit <= 1500 even in the documented forced fallback.
    # Lowering the limit to a stalled count of e.g. 40 would hide a broken map.
    for candidate, result in sorted(candidates, key=distance):
        count = result.count_at_32
        if count is not None and 1000 <= count <= 1500:
            forced = attempt(candidate, result.seed, ring_limit=count)
            if forced.in_window:
                return finish(candidate, forced, True)
    raise RuntimeError(f"No valid pacing for map {m.id}, seed {seed} after {len(attempts)} probes")
