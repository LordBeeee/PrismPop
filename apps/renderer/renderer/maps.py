"""Validated map sources, compiled geometry and deterministic visual variants."""

import hashlib
import json
import math
import random
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ROOT = Path(__file__).resolve().parents[3]
MAPS_DIR = ROOT / "maps"
Vec = tuple[float, float]
Positive = Annotated[float, Field(gt=0, le=1000)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, populate_by_name=True)


class Segment(Model):
    type: Literal["segment"]
    a: Vec
    b: Vec
    thickness: Positive


class Polyline(Model):
    type: Literal["polyline"]
    points: Annotated[list[Vec], Field(min_length=2, max_length=128)]
    thickness: Positive
    closed: bool = False


class Arc(Model):
    type: Literal["arc"]
    center: Vec
    radius: Positive
    startDeg: float
    endDeg: float
    thickness: Positive
    segments: Annotated[int, Field(ge=3, le=180)] = 24

    @model_validator(mode="after")
    def valid_sweep(self):
        if not 0 < abs(self.endDeg - self.startDeg) <= 360:
            raise ValueError("Arc sweep must be nonzero and at most 360 degrees")
        return self


class Rotor(Model):
    type: Literal["rotor"]
    center: Vec
    length: Positive
    thickness: Positive
    omegaDegPerS: Annotated[float, Field(ge=-180, le=180)]
    arms: Annotated[int, Field(ge=1, le=8)] = 2


class Peg(Model):
    type: Literal["peg"]
    position: Vec
    radius: Positive


Obstacle = Annotated[Segment | Polyline | Arc | Rotor | Peg, Field(discriminator="type")]


class Arena(Model):
    center: Vec
    radius: Annotated[float, Field(gt=40, le=440)]


class Spawn(Model):
    position: Vec
    velocity: Vec = (0, 0)


class Physics(Model):
    gravity: Vec = (0, 900)
    ballRadius: Annotated[float, Field(ge=7, le=12)] = 9
    elasticity: Annotated[float, Field(ge=0, le=1)] = 0.55
    friction: Annotated[float, Field(ge=0, le=1)] = 0.25


class RuleSpec(Model):
    squeezeDot: Annotated[float, Field(ge=-1, lt=0)] = -0.6
    squeezeTicks: Annotated[int, Field(ge=1, le=240)] = 12
    popCooldownS: Annotated[float, Field(ge=0, le=10)] = 0.4
    maxPopsPerStep: Annotated[int, Field(ge=1, le=6)] = 6
    minPressure: Annotated[float, Field(ge=0)] = 0


Hex = Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]


class Theme(Model):
    bgTop: Hex = "#101C32"
    bgBottom: Hex = "#080A13"
    ring: Hex = "#89D9EE"
    edge: Hex = "#A3B9CE"


class Hud(Model):
    showLimit: bool = False


class MapSpec(Model):
    id: Annotated[str, Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")]
    kind: str
    name: Annotated[str, Field(min_length=1, max_length=32)]
    arena: Arena
    spawn: Spawn
    physics: Physics = Field(default_factory=Physics)
    rules: RuleSpec = Field(default_factory=RuleSpec)
    obstacles: Annotated[list[Obstacle], Field(min_length=1, max_length=128)]
    theme: Theme = Field(default_factory=Theme)
    hud: Hud = Field(default_factory=Hud)


@dataclass(frozen=True)
class Rules:
    squeeze_dot: float = -0.6
    squeeze_ticks: int = 12
    pop_cooldown_s: float = 0.4
    max_pops_per_step: int = 6
    min_pressure: float = 0


@dataclass(frozen=True)
class RotorGeometry:
    center: Vec
    length: float
    thickness: float
    omega: float
    arms: int
    angle: float = 0


@dataclass(frozen=True)
class Map:
    id: str
    name: str
    center: Vec
    radius: float
    spawn: Vec
    velocity: Vec
    gravity: Vec
    ball_radius: float
    edges: tuple
    rules: Rules
    kind: str = "wedge_bowl"
    pegs: tuple = ()
    rotors: tuple[RotorGeometry, ...] = ()
    theme: tuple = ("#101C32", "#080A13", "#89D9EE", "#A3B9CE")
    show_limit: bool = False
    elasticity: float = 0.55
    friction: float = 0.25
    variation: tuple = (False, 0, -1)
    obstacle_types: tuple = ()


def segment_distance(point, start, end):
    dx, dy = end[0] - start[0], end[1] - start[1]
    if dx == dy == 0:
        raise ValueError("Segment endpoints must differ")
    t = max(0, min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy)
                   / (dx * dx + dy * dy)))
    return math.dist(point, (start[0] + dx * t, start[1] + dy * t))


def compile_map(data) -> Map:
    spec = MapSpec.model_validate(data)
    center, radius = spec.arena.center, spec.arena.radius
    spawn, br = spec.spawn.position, spec.physics.ballRadius
    edges, pegs, rotors = [], [], []

    def inside(point, margin):
        if math.dist(point, center) + margin >= radius - 4:
            raise ValueError("Geometry must be inside arena with a margin")

    def edge(a, b, thickness):
        inside(a, thickness / 2)
        inside(b, thickness / 2)
        if segment_distance(spawn, a, b) <= br + thickness / 2:
            raise ValueError("Spawn intersects obstacle")
        edges.append((a, b, thickness))

    inside(spawn, br)
    for obstacle in spec.obstacles:
        if isinstance(obstacle, Segment):
            edge(obstacle.a, obstacle.b, obstacle.thickness)
        elif isinstance(obstacle, Polyline):
            points = obstacle.points + ([obstacle.points[0]] if obstacle.closed else [])
            for a, b in zip(points, points[1:]):
                edge(a, b, obstacle.thickness)
        elif isinstance(obstacle, Arc):
            points = []
            for i in range(obstacle.segments + 1):
                angle = math.radians(obstacle.startDeg +
                                     (obstacle.endDeg - obstacle.startDeg) * i / obstacle.segments)
                points.append((obstacle.center[0] + obstacle.radius * math.cos(angle),
                               obstacle.center[1] + obstacle.radius * math.sin(angle)))
            for a, b in zip(points, points[1:]):
                edge(a, b, obstacle.thickness)
        elif isinstance(obstacle, Peg):
            inside(obstacle.position, obstacle.radius)
            if math.dist(spawn, obstacle.position) <= br + obstacle.radius:
                raise ValueError("Spawn intersects peg")
            pegs.append((obstacle.position, obstacle.radius))
        else:
            reach = obstacle.length / 2 + obstacle.thickness / 2
            inside(obstacle.center, reach)
            if math.dist(spawn, obstacle.center) <= reach + br:
                raise ValueError("Spawn intersects rotor swept area")
            rotors.append(RotorGeometry(obstacle.center, obstacle.length, obstacle.thickness,
                                       math.radians(obstacle.omegaDegPerS), obstacle.arms))
    r = spec.rules
    return Map(spec.id, spec.name, center, radius, spawn, spec.spawn.velocity,
               spec.physics.gravity, br, tuple(edges),
               Rules(r.squeezeDot, r.squeezeTicks, r.popCooldownS, r.maxPopsPerStep, r.minPressure),
               spec.kind, tuple(pegs), tuple(rotors), tuple(spec.theme.model_dump().values()),
               spec.hud.showLimit, spec.physics.elasticity, spec.physics.friction,
               obstacle_types=tuple(o.type for o in spec.obstacles))


def manifest():
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(MAPS_DIR.glob("*.json"))]


def load_map(name: str, seed: int = 0) -> Map:
    if name == "random_composition":
        return random_composition(seed)
    found = [d for d in manifest() if d["id"] == name]
    if not found:
        found = [d for d in manifest() if d["kind"] == name]
    if not found:
        raise ValueError(f"Unknown map {name!r}; use list-maps")
    return compile_map(found[0])


THEMES = (
    ("#101C32", "#080A13", "#89D9EE", "#A3B9CE"),
    ("#231333", "#0D0918", "#C9A1FF", "#E0BEEB"),
    ("#102C2A", "#060F16", "#7FF1CE", "#B4D8BC"),
    ("#302016", "#130B13", "#FFD58A", "#E9BCAD"),
)


def variant(m: Map, seed: int) -> Map:
    rng = random.Random(seed ^ 0xA17E)
    mirror, turns, theme_index = bool(rng.getrandbits(1)), rng.randrange(4), rng.randrange(4)

    def vector(v):
        x, y = v
        if mirror:
            x = -x
        for _ in range(turns):
            x, y = -y, x
        return x, y

    def point(p):
        x, y = vector((p[0] - m.center[0], p[1] - m.center[1]))
        return m.center[0] + x, m.center[1] + y

    return replace(m, spawn=point(m.spawn), velocity=vector(m.velocity), gravity=vector(m.gravity),
                   edges=tuple((point(a), point(b), t) for a, b, t in m.edges),
                   pegs=tuple((point(p), r) for p, r in m.pegs),
                   rotors=tuple(replace(r, center=point(r.center),
                               omega=-r.omega if mirror else r.omega,
                               angle=turns * math.pi / 2 +
                               (math.pi - r.angle if mirror else r.angle))
                                for r in m.rotors),
                   theme=THEMES[theme_index], variation=(mirror, turns * 90, theme_index))


def random_composition(seed: int) -> Map:
    rng = random.Random(seed ^ 0xC0A905E)
    source = json.loads(json.dumps(rng.choice(manifest())))
    source.update(id="random_composition", kind="random_composition", name="Lucky Geometry")
    width = rng.choice((12, 14, 16, 18))
    source["obstacles"][:2] = [
        {"type": "segment", "a": [540 - width, 610], "b": [540, 1380], "thickness": 8},
        {"type": "segment", "a": [540 + width, 610], "b": [540, 1380], "thickness": 8},
    ]
    source["rules"]["popCooldownS"] = 1.0
    source["spawn"]["position"] = [540, 580]
    return compile_map(source)


def select_map(account_id: str, previous_map_id: str | None, seed: int,
               candidates: list[str] | None = None) -> str:
    choices = sorted(set(candidates if candidates is not None else
                         [m["id"] for m in manifest()] + ["random_composition"]))
    choices = [m for m in choices if m != previous_map_id]
    if not choices:
        raise ValueError("No alternative map is available")
    digest = hashlib.sha256(f"{account_id}:{seed}".encode()).digest()
    return choices[int.from_bytes(digest[:8], "big") % len(choices)]


def restore_map(data: dict) -> Map:
    """Restore the compiled map recorded in a render sidecar, not today's source JSON."""
    data = dict(data)
    data["rules"] = Rules(**data["rules"])
    data["rotors"] = tuple(RotorGeometry(**r) for r in data.get("rotors", ()))
    return Map(**data)
