"""CPU Skia drawing; all visual variation is derived from seed and frame index."""

import hashlib
import math
import random
from pathlib import Path

import numpy as np
import skia

from .maps import ROOT
from .sim import COLOURS, FPS

WIDTH, HEIGHT = 1080, 1920


def colour(hex_colour, alpha=255):
    return skia.ColorSetARGB(alpha, *bytes.fromhex(hex_colour.lstrip("#")))


class Painter:
    def __init__(self, map_spec=None):
        self.map = map_spec
        self.pixels = np.zeros((HEIGHT, WIDTH, 4), dtype=np.uint8)
        info = skia.ImageInfo.Make(WIDTH, HEIGHT, skia.kRGBA_8888_ColorType,
                                   skia.kUnpremul_AlphaType)
        self.surface = skia.Surface.MakeRasterDirect(info, self.pixels, self.pixels.strides[0])
        if self.surface is None:
            raise RuntimeError("Could not create Skia raster surface")
        self.canvas = self.surface.getCanvas()
        font_path = ROOT / "assets" / "fonts" / "Outfit.ttf"
        self.typeface = skia.Typeface.MakeFromFile(str(font_path))
        if self.typeface is None:
            raise RuntimeError(f"Bundled OFL font missing or unreadable: {font_path}")
        coordinates = skia.FontArguments.VariationPosition.Coordinates([
            skia.FontArguments.VariationPosition.Coordinate(int.from_bytes(b"wght", "big"), 450)
        ])
        position = skia.FontArguments.VariationPosition(coordinates)
        arguments = skia.FontArguments().setVariationDesignPosition(position)
        self.typeface = self.typeface.makeClone(arguments)
        self.fonts = {size: skia.Font(self.typeface, size) for size in (22, 26, 30, 38, 72, 104)}
        self.palette = [colour(c) for c in COLOURS]
        self._background()
        self.background_pixels = self.pixels.copy()
        self.paint = skia.Paint(AntiAlias=True)
        self.particles = []
        self.events_seen = 0
        self.last_tick = -1
        self.last_seed = None

    def _background(self):
        theme = self.map.theme if self.map else ("#101C32", "#080A13", "#89D9EE", "#A3B9CE")
        self.canvas.clear(colour(theme[1]))
        shader = skia.GradientShader.MakeLinear(
            [(0, 0), (0, HEIGHT)], [colour(theme[0]), colour(theme[1])])
        self.canvas.drawPaint(skia.Paint(Shader=shader))
        # Sparse fixed grid gives the dark canvas a little depth.
        dot = skia.Paint(Color=colour("#27364C", 130), AntiAlias=True)
        for y in range(42, HEIGHT, 48):
            for x in range(36, WIDTH, 48):
                self.canvas.drawCircle(x, y, 1, dot)

    def text(self, text, x, y, size, hex_colour="#EAF1FA", *, center=False):
        font = self.fonts[size]
        if center:
            x -= font.measureText(text) / 2
        self.canvas.drawString(text, x, y, font,
                               skia.Paint(Color=colour(hex_colour), AntiAlias=True))

    def line(self, a, b, hex_colour, width, alpha=255):
        self.canvas.drawLine(*a, *b, skia.Paint(Color=colour(hex_colour, alpha),
                             StrokeWidth=width, StrokeCap=skia.Paint.kRound_Cap,
                             AntiAlias=True))

    def draw(self, sim):
        c, m = self.canvas, sim.map
        if self.map != m:
            self.map = m
            self._background()
            self.background_pixels = self.pixels.copy()
        if sim.tick < self.last_tick or sim.seed != self.last_seed:
            self.events_seen = 0
            self.particles.clear()
        self.last_tick, self.last_seed = sim.tick, sim.seed
        for index in range(self.events_seen, len(sim.events)):
            tick, kind, parent_colour, x, y = sim.events[index]
            rng = random.Random(sim.seed ^ (index * 7919) ^ 0xF1AE)
            for particle in range(300 if kind == "explode" else 6):
                angle = rng.random() * math.tau
                speed = rng.uniform(140, 600) if kind == "explode" else rng.uniform(40, 140)
                lifespan = rng.uniform(1.2, 2.8) if kind == "explode" else 0.35
                self.particles.append((tick, x, y, math.cos(angle) * speed,
                                       math.sin(angle) * speed, lifespan,
                                       particle % 7 if kind == "explode" else parent_colour,
                                       kind == "explode"))
        self.events_seen = len(sim.events)
        self.particles = [p for p in self.particles if (sim.tick - p[0]) / 120 < p[5]]
        # Both buffers use the same RGBA layout. Avoid Skia's unpremultiplied-image
        # conversion on a full portrait canvas on every frame.
        np.copyto(self.pixels, self.background_pixels)
        self.text("PRISMPOP  /  PHYSICS LAB", 540, 225, 26, "#83A5BE", center=True)
        title_size = 72 if self.fonts[72].measureText(m.name) <= 790 else 38
        self.text(m.name, 540, 316, title_size, center=True)
        self.text("SQUEEZE  /  SPLIT  /  REPEAT", 540, 368, 22, "#83A5BE", center=True)
        self.text(f"{len(sim.balls):,}", 540, 500, 104, center=True)
        if m.show_limit:
            self.text(f"LIMIT {sim.ring_limit:,}", 540, 532, 22, "#83A5BE", center=True)
        c.save()
        explosion_age = None
        if sim.explode_tick is not None:
            explosion_age = (sim.tick - sim.explode_tick) / 120
            shake = 14 * max(0, 1 - explosion_age / 0.5)
            c.translate(shake * math.sin(sim.tick * 2.7), shake * math.cos(sim.tick * 3.1))
        if explosion_age is None:
            for width, alpha in ((24, 12), (15, 24), (8, 255)):
                c.drawCircle(*m.center, m.radius, skia.Paint(
                    Color=colour(m.theme[2], alpha), Style=skia.Paint.kStroke_Style,
                    StrokeWidth=width, AntiAlias=True))
        else:
            for shard in sim.shards:
                self.line(shard.body.local_to_world(shard.a), shard.body.local_to_world(shard.b),
                          m.theme[2], 6)
        for a, b, thickness in m.edges:
            self.line(a, b, "#30485F", thickness + 8)
        for a, b, thickness in m.edges:
            self.line(a, b, m.theme[3], thickness)
        for peg in sim.pegs:
            c.drawCircle(*peg.offset, peg.radius + 3,
                         skia.Paint(Color=colour("#30485F"), AntiAlias=True))
            c.drawCircle(*peg.offset, peg.radius,
                         skia.Paint(Color=colour(m.theme[3]), AntiAlias=True))
        for edge in sim.rotor_edges:
            self.line(edge.body.local_to_world(edge.a), edge.body.local_to_world(edge.b),
                      m.theme[3], edge.radius * 2)
            c.drawCircle(*edge.body.position, 6,
                         skia.Paint(Color=colour(m.theme[2]), AntiAlias=True))
        p = self.paint
        for ball in sim.balls.values():
            x, y = ball.body.position
            p.setColor(colour(COLOURS[ball.colour], 90))
            c.drawCircle(x, y, m.ball_radius, p)
            p.setColor(self.palette[ball.colour])
            c.drawCircle(x, y, m.ball_radius - 1, p)
            p.setColor(colour("#FFFFFF", 100))
            c.drawCircle(x - 2.2, y - 2.2, m.ball_radius * 0.28, p)
        for tick, x, y, vx, vy, life, index, confetti in self.particles:
            age = (sim.tick - tick) / 120
            px, py = x + vx * age, y + vy * age + 180 * age * age
            p.setColor(colour(COLOURS[index], round(255 * (1 - age / life))))
            if confetti:
                c.save()
                c.translate(px, py)
                c.rotate(age * 200 + index * 40)
                c.drawRect(skia.Rect.MakeXYWH(-3, -5, 6, 10), p)
                c.restore()
            else:
                c.drawCircle(px, py, 2.5, p)
        for tick, kind, index, x, y in reversed(sim.events):
            age = (sim.tick - tick) / 120
            if age > 0.15:
                break
            if kind == "pop":
                c.drawCircle(x, y, 9 + age * 110, skia.Paint(
                    Color=colour(COLOURS[index], round(170 * (1 - age / 0.15))),
                    Style=skia.Paint.kStroke_Style, StrokeWidth=2, AntiAlias=True))
        c.restore()
        self.text("PRESSURE", 130, 1460, 22, "#83A5BE")
        self.text("RING RELEASED" if explosion_age is not None else "BUILDING UP", 665, 1460,
                  22, "#83A5BE")
        rect = skia.Rect.MakeXYWH(130, 1480, 720, 10)
        c.drawRoundRect(rect, 5, 5, skia.Paint(Color=colour("#25334B")))
        progress = min(1, len(sim.balls) / sim.ring_limit)
        if progress > 0:
            c.drawRoundRect(skia.Rect.MakeXYWH(130, 1480, 720 * progress, 10), 5, 5,
                            skia.Paint(Color=colour(m.theme[2])))
        for index, hex_colour in enumerate(COLOURS):
            c.drawCircle(438 + index * 34, 1610, 6,
                         skia.Paint(Color=colour(hex_colour), AntiAlias=True))
        self.text("ONE BALL. ENDLESS POSSIBILITIES.", 540, 1670, 22, "#617C99", center=True)
        if explosion_age is not None:
            if explosion_age < 4 / FPS:
                c.drawPaint(skia.Paint(Color=colour("#FFFFFF", 225)))
            if explosion_age >= 3:
                c.drawPaint(skia.Paint(Color=colour("#080A13", min(255,
                            round(255 * (explosion_age - 3) / 0.5)))))
        return self.pixels

    def pixel_hash(self):
        return hashlib.sha256(self.pixels.tobytes()).hexdigest()

    def save_png(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        data = self.surface.makeImageSnapshot().encodeToData()
        if data is None:
            raise RuntimeError("PNG encoding failed")
        path.write_bytes(bytes(data))
