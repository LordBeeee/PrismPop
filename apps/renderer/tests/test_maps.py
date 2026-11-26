import copy
import json
import math
from dataclasses import asdict

import pymunk
import pytest

from renderer.maps import (
    compile_map,
    load_map,
    manifest,
    random_composition,
    restore_map,
    select_map,
    variant,
)
from renderer.sim import Simulation


def test_library_has_required_obstacle_variety():
    maps = [load_map(d["id"]) for d in manifest()]
    assert len(maps) >= 10
    assert len({m.id for m in maps}) == len(maps)
    assert sum(set(m.obstacle_types) <= {"segment", "polyline"} for m in maps) >= 4
    assert sum("arc" in m.obstacle_types for m in maps) >= 4
    assert sum(bool(m.rotors) for m in maps) >= 2
    assert any(m.pegs for m in maps)


def test_seeded_generator_and_variants_repeat_and_vary():
    assert random_composition(42) == random_composition(42)
    assert random_composition(42) != random_composition(43)
    m = load_map("windmill")
    assert variant(m, 42) == variant(m, 42)
    variations = {variant(m, seed).variation for seed in range(100)}
    assert {v[0] for v in variations} == {True, False}
    assert {v[1] for v in variations} == {0, 90, 180, 270}
    assert {v[2] for v in variations} == {0, 1, 2, 3}
    for seed in range(20):
        v = variant(m, seed)
        assert math.dist(v.spawn, v.center) == pytest.approx(math.dist(m.spawn, m.center))
        assert math.hypot(*v.gravity) == math.hypot(*m.gravity)
        for original, changed in zip(m.edges, v.edges):
            assert math.dist(*original[:2]) == pytest.approx(math.dist(*changed[:2]))


def test_account_selection_never_repeats_and_is_independent_of_global_random():
    last = None
    for seed in range(100):
        choice = select_map("account-1", last, seed)
        assert choice != last
        assert choice == select_map("account-1", last, seed)
        last = choice
    with pytest.raises(ValueError, match="alternative"):
        select_map("a", "only", 1, ["only"])


def test_arcs_pegs_and_rotors_are_real_collision_shapes():
    arc_map = load_map("spiral")
    assert len(arc_map.edges) > 30
    sim = Simulation(load_map("windmill"), 42)
    assert len(sim.rotor_edges) == 8
    body = sim.rotor_edges[0].body
    assert body.body_type == pymunk.Body.KINEMATIC
    before = body.angle
    for _ in range(120):
        sim.step()
    assert body.angle - before == pytest.approx(body.angular_velocity)
    assert all(edge.collision_type == 2 for edge in sim.rotor_edges)
    pegs = Simulation(load_map("pegboard"), 42).pegs
    assert len(pegs) == 12
    assert all(isinstance(p, pymunk.Circle) and p.collision_type == 2 for p in pegs)


@pytest.mark.parametrize("mutation", [
    lambda d: d["obstacles"][0].update(type="unknown"),
    lambda d: d["spawn"].update(position=[540, 1380]),
    lambda d: d["obstacles"][0].update(a=[0, 0]),
    lambda d: d["physics"].update(ballRadius=20),
    lambda d: d["physics"].update(gravity=[float("nan"), 900]),
    lambda d: d["obstacles"][0].update(b=d["obstacles"][0]["a"]),
])
def test_invalid_sources_are_rejected(mutation):
    source = copy.deepcopy(next(d for d in manifest() if d["id"] == "wedge"))
    mutation(source)
    with pytest.raises(ValueError):
        compile_map(source)


def test_sidecar_restores_compiled_geometry_and_physics():
    m = variant(load_map("gear_pit"), 77)
    restored = restore_map(json.loads(json.dumps(asdict(m))))
    a, b = Simulation(m, 42), Simulation(restored, 42)
    for _ in range(100):
        a.frame()
        b.frame()
        assert a.position_hash() == b.position_hash()
