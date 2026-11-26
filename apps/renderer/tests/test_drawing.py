import hashlib

from renderer.draw import Painter
from renderer.maps import load_map
from renderer.sim import Simulation


def pixel_trace(seed):
    painter = Painter()
    sim = Simulation(load_map("wedge"), seed)
    trace = hashlib.sha256()
    for _ in range(100):
        sim.frame()
        pixels = painter.draw(sim)
        assert pixels.shape == (1920, 1080, 4)
        trace.update(pixels.data)
    return trace.hexdigest()


def test_first_100_frames_have_identical_pixel_hash():
    assert pixel_trace(42) == pixel_trace(42)


def test_preview_png_is_real_image(tmp_path):
    painter = Painter()
    painter.draw(Simulation(load_map("wedge"), 42))
    path = tmp_path / "preview.png"
    painter.save_png(path)
    assert path.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")


def test_particles_are_bounded_and_repeatable_when_redrawing():
    sim = Simulation(load_map("wedge"), 42)
    sim.tick = 12
    sim.events.append((12, "pop", 0, 540, 980))
    painter = Painter(sim.map)
    painter.draw(sim)
    assert len(painter.particles) == 6
    first = painter.pixel_hash()
    painter.draw(sim)
    assert len(painter.particles) == 6
    assert painter.pixel_hash() == first
    sim.tick = 60
    painter.draw(sim)
    assert painter.particles == []
    sim.events.append((60, "explode", 1328, 540, 980))
    painter.draw(sim)
    assert len(painter.particles) == 300
    other = Painter(sim.map)
    other.draw(sim)
    assert other.pixel_hash() == painter.pixel_hash()
