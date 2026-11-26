from dataclasses import replace

import pymunk
import pytest

from renderer.maps import Rules, load_map
from renderer.sim import COLOURS, DT, HARD_CAP, Simulation, squeeze_pair


def trapped_map(**rule_changes):
    m = load_map("wedge")
    return replace(m, spawn=(540, 980), gravity=(0, 0), edges=(
        ((534, 900), (534, 1060), 2), ((546, 900), (546, 1060), 2)),
        rules=replace(Rules(), **rule_changes))


def test_initial_ball_and_seeded_limits():
    m = load_map("wedge")
    limits = set()
    for seed in range(50):
        s = Simulation(m, seed)
        assert len(s.balls) == 1
        assert s.balls[0].colour == 0
        assert 1000 <= s.ring_limit <= 1500
        limits.add(s.ring_limit)
    assert len(limits) > 10


def test_actual_contacts_in_wedge_pop_after_consecutive_ticks():
    s = Simulation(trapped_map(squeeze_ticks=4), 42)
    for _ in range(3):
        s.step()
        assert len(s.balls) == 1
    s.step()
    assert len(s.balls) == 2
    assert {b.colour for b in s.balls.values()} == {1}
    assert len(s.events) == 1
    assert all(b.cooldown_until == s.tick + round(0.4 / DT) for b in s.balls.values())


def test_free_ball_and_ball_collisions_do_not_pop():
    m = replace(load_map("wedge"), edges=(), gravity=(0, 0))
    s = Simulation(m, 42)
    s.add_ball(m.spawn, (0, 0), 0, 0)
    for _ in range(120):
        s.step()
    assert len(s.balls) == 2
    assert s.events == []


def test_colour_cycle_from_actual_pops():
    s = Simulation(trapped_map(), 42)
    pair = pymunk.Vec2d(1, 0), pymunk.Vec2d(-1, 0)
    ball = next(iter(s.balls.values()))
    colours = [ball.colour]
    for _ in range(7):
        s._pop(ball, pair)
        ball = s.balls[max(s.balls)]
        colours.append(ball.colour)
    assert colours == [0, 1, 2, 3, 4, 5, 6, 0]
    assert len(COLOURS) == 7


def test_same_shape_and_parallel_contacts_are_not_squeeze():
    right, left = pymunk.Vec2d(1, 0), pymunk.Vec2d(-1, 0)
    assert squeeze_pair([(0, right, 5), (0, left, 5)], -0.6) is None
    assert squeeze_pair([(0, right, 5), (1, right, 5)], -0.6) is None
    assert squeeze_pair([(0, right, 5), (1, left, 5)], -0.6) == (right, left)
    assert squeeze_pair([(0, right, 5), (1, left, 5)], -0.6, 6) is None


def test_contact_loss_resets_consecutive_tick_counter():
    s = Simulation(trapped_map(squeeze_ticks=4), 42)
    s.step()
    s.step()
    assert s.balls[0].squeeze_ticks == 2
    s.balls[0].body.position = (800, 980)
    s.step()
    assert s.balls[0].squeeze_ticks == 0


def test_explosion_is_strictly_greater_and_stops_pops():
    s = Simulation(trapped_map(squeeze_ticks=1, pop_cooldown_s=0), 42, ring_limit=2)
    s.step()
    assert len(s.balls) == 2
    assert s.explode_tick is None
    for _ in range(20):
        s.step()
        if s.explode_tick is not None:
            break
    assert len(s.balls) == 3
    assert len(s.shards) == 180
    assert not any(shape in s.space.shapes for shape in s.ring)
    explode_tick = s.explode_tick
    for _ in range(420):
        s.step()
    assert s.explode_tick == explode_tick
    assert len(s.balls) == 3
    assert s.finished


def trace(seed):
    s = Simulation(trapped_map(squeeze_ticks=2), seed)
    result = []
    for _ in range(100):
        s.frame()
        result.append(s.position_hash())
    return result


def test_same_seed_replays_every_frame_and_other_seed_differs():
    assert trace(42) == trace(42)
    assert trace(42) != trace(43)


def test_per_step_pop_limit_and_hard_cap():
    s = Simulation(trapped_map(squeeze_ticks=1, pop_cooldown_s=0, max_pops_per_step=1), 42,
                   ring_limit=2199)
    for _ in range(50):
        before = len(s.balls)
        s.step()
        assert len(s.balls) - before <= 1
    # Fill the space with real shapes and exercise the step cap, not just a numeric constant.
    for i in range(HARD_CAP - len(s.balls)):
        s.add_ball((5000 + i % 50 * 25, 5000 + i // 50 * 25), (0, 0), 0, 0)
    s.step()
    assert len(s.balls) == HARD_CAP


def test_unknown_map_is_clear_error():
    with pytest.raises(ValueError, match="Unknown map"):
        load_map("../../missing")
