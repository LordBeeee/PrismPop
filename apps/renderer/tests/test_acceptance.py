from renderer.maps import load_map
from renderer.sim import FPS, Simulation


def test_p1_demo_reaches_real_ring_limit_in_target_window():
    sim = Simulation(load_map("wedge"), 42)
    previous = 1
    for _ in range(40 * FPS):
        sim.frame()
        assert len(sim.balls) >= previous
        previous = len(sim.balls)
        if sim.explode_tick is None:
            assert len(sim.balls) <= sim.ring_limit
        else:
            assert len(sim.balls) == sim.ring_limit + 1
        if sim.finished:
            break
    assert sim.finished
    assert 26 <= sim.explode_tick / 120 <= 36
    assert 30 <= sim.time <= 40
