"""Fixed-step physics. No drawing, clock, global random or filesystem access."""

import hashlib
import math
import random
import struct
from dataclasses import dataclass
from itertools import combinations

import pymunk

from .maps import Map

FPS = 30
DT = 1 / 120
HARD_CAP = 2200
COLOURS = ("#FF3B30", "#FF9500", "#FFD60A", "#34C759", "#0A84FF", "#5E5CE6", "#BF5AF2")


@dataclass
class Ball:
    id: int
    body: pymunk.Body
    shape: pymunk.Circle
    colour: int
    cooldown_until: int
    squeeze_ticks: int = 0


def squeeze_pair(contacts, threshold, min_pressure=0):
    for (shape1, normal1, impulse1), (shape2, normal2, impulse2) in combinations(contacts, 2):
        if (shape1 != shape2 and normal1.dot(normal2) <= threshold
                and min(impulse1, impulse2) >= min_pressure):
            return normal1, normal2
    return None


class Simulation:
    def __init__(self, map_spec: Map, seed: int, *, ring_limit: int | None = None):
        self.map = map_spec
        self.seed = seed
        self.rng = random.Random(seed)
        self.effects_rng = random.Random(seed ^ 0x5EED)
        drawn_limit = self.rng.randint(1000, 1500)
        self.ring_limit = drawn_limit if ring_limit is None else ring_limit
        if not 1 <= self.ring_limit < HARD_CAP:
            raise ValueError("ring limit must be between 1 and 2199")
        self.space = pymunk.Space()
        self.space.gravity = map_spec.gravity
        self.space.iterations = 10
        self.space.sleep_time_threshold = float("inf")
        self.space.use_spatial_hash(map_spec.ball_radius * 2, 10000)
        self.balls: dict[int, Ball] = {}
        self.next_id = 0
        self.tick = 0
        self.explode_tick = None
        self.contacts = {}
        self.events = []
        self.shards = []
        self.ring = []
        self.edges = []
        self.pegs = []
        self.rotor_edges = []
        self.shape_ids = {}
        self.space.on_collision(1, 2, post_solve=self._contact)
        cx, cy = map_spec.center
        for i in range(180):
            a, b = i * math.tau / 180, (i + 1) * math.tau / 180
            start = (cx + map_spec.radius * math.cos(a), cy + map_spec.radius * math.sin(a))
            end = (cx + map_spec.radius * math.cos(b), cy + map_spec.radius * math.sin(b))
            self.ring.append(self._edge(start, end, 8))
        for start, end, thickness in map_spec.edges:
            self.edges.append(self._edge(start, end, thickness))
        for position, radius in map_spec.pegs:
            shape = pymunk.Circle(self.space.static_body, radius, position)
            self._register_obstacle(shape)
            self.pegs.append(shape)
        for rotor in map_spec.rotors:
            body = pymunk.Body(body_type=pymunk.Body.KINEMATIC)
            body.position = rotor.center
            body.angle, body.angular_velocity = rotor.angle, rotor.omega
            self.space.add(body)
            for arm in range(rotor.arms):
                angle = math.tau * arm / rotor.arms
                end = (math.cos(angle) * rotor.length / 2, math.sin(angle) * rotor.length / 2)
                shape = pymunk.Segment(body, (0, 0), end, rotor.thickness / 2)
                self._register_obstacle(shape)
                self.rotor_edges.append(shape)
        self.add_ball(map_spec.spawn, map_spec.velocity, 0, 0)

    @property
    def time(self):
        return self.tick * DT

    @property
    def finished(self):
        return self.explode_tick is not None and self.tick >= self.explode_tick + 420

    def _edge(self, start, end, thickness):
        shape = pymunk.Segment(self.space.static_body, start, end, thickness / 2)
        self._register_obstacle(shape)
        return shape

    def _register_obstacle(self, shape):
        shape.collision_type = 2
        shape.elasticity = 0.6
        shape.friction = 0.25
        self.shape_ids[shape] = len(self.shape_ids)
        self.space.add(shape)

    def add_ball(self, position, velocity, colour, cooldown):
        radius = self.map.ball_radius
        body = pymunk.Body(1, pymunk.moment_for_circle(1, 0, radius))
        body.position, body.velocity = position, velocity
        shape = pymunk.Circle(body, radius)
        shape.elasticity = self.map.elasticity
        shape.friction, shape.collision_type = self.map.friction, 1
        ball = Ball(self.next_id, body, shape, colour, self.tick + cooldown)
        shape.ball_id = ball.id
        self.next_id += 1
        self.balls[ball.id] = ball
        self.space.add(body, shape)
        return ball

    def _contact(self, arbiter, space, data):
        ball_shape, edge = arbiter.shapes
        # Pymunk's normal points from the first shape (ball) to the second (edge).
        self.contacts.setdefault(ball_shape.ball_id, []).append(
            (self.shape_ids[edge], -arbiter.normal, arbiter.total_impulse.length))

    def _pop(self, ball, pair):
        position, velocity = ball.body.position, ball.body.velocity
        direction = (pair[0] - pair[1]).perpendicular().normalized()
        self.space.remove(ball.body, ball.shape)
        del self.balls[ball.id]
        cooldown = round(self.map.rules.pop_cooldown_s / DT)
        for sign in (-1, 1):
            jitter = pymunk.Vec2d(self.rng.uniform(-12, 12), self.rng.uniform(-12, 12))
            self.add_ball(position + direction * sign * 0.6 * self.map.ball_radius,
                          velocity * 0.5 + direction * sign * 60 + jitter,
                          (ball.colour + 1) % 7, cooldown)
        self.events.append((self.tick, "pop", ball.colour, position.x, position.y))

    def _explode(self):
        self.explode_tick = self.tick
        self.events.append((self.tick, "explode", len(self.balls), *self.map.center))
        center = pymunk.Vec2d(*self.map.center)
        for segment in self.ring:
            self.space.remove(segment)
            midpoint = (segment.a + segment.b) / 2
            body = pymunk.Body(0.2, pymunk.moment_for_segment(0.2, segment.a - midpoint,
                                                          segment.b - midpoint, 4))
            body.position = midpoint
            shape = pymunk.Segment(body, segment.a - midpoint, segment.b - midpoint, 4)
            # Decorative shards do not change ball physics after explosion.
            shape.filter = pymunk.ShapeFilter(mask=0)
            body.velocity = (midpoint - center).normalized() * self.effects_rng.uniform(250, 550)
            body.angular_velocity = self.effects_rng.uniform(-8, 8)
            self.space.add(body, shape)
            self.shards.append(shape)

    def step(self):
        self.contacts = {}
        for ball in self.balls.values():
            v = ball.body.velocity
            if v.length_squared > 1800**2:
                ball.body.velocity = v.normalized() * 1800
        self.space.step(DT)
        self.tick += 1
        if self.explode_tick is not None:
            return
        pops = 0
        rules = self.map.rules
        for ball in list(self.balls.values()):  # insertion order is monotonically increasing ID
            if self.tick < ball.cooldown_until:
                ball.squeeze_ticks = 0
                continue
            contacts = sorted(self.contacts.get(ball.id, ()), key=lambda c: c[0])
            pair = squeeze_pair(contacts, rules.squeeze_dot, rules.min_pressure)
            ball.squeeze_ticks = ball.squeeze_ticks + 1 if pair else 0
            if (ball.squeeze_ticks >= rules.squeeze_ticks and pops < rules.max_pops_per_step
                    and len(self.balls) < HARD_CAP):
                self._pop(ball, pair)
                pops += 1
                if len(self.balls) > self.ring_limit:
                    self._explode()
                    break

    def frame(self):
        for _ in range(4):
            self.step()

    def position_hash(self):
        digest = hashlib.sha256()
        for b in self.balls.values():
            digest.update(struct.pack("<IIdddd", b.id, b.colour, b.body.position.x,
                                      b.body.position.y, b.body.velocity.x, b.body.velocity.y))
        return digest.hexdigest()
